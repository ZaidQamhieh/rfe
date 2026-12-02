//! Mints one-time pairing codes for a phone and ends the live pairing QR, both over the agent's local socket.
//! The code is returned once to be shown and is never written to disk or the log, and no copy is kept.

use crate::agent_client::{AgentError, GeneratedCode};
use crate::applog;
use crate::health::STATUS_FORBIDDEN;
use crate::local_transport::LocalClient;
use serde::Serialize;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the agent program may take to answer one admin command before it is stopped.
const CLI_TIMEOUT: Duration = Duration::from_secs(10);

/// How often a running agent program is checked for having finished.
const CLI_POLL: Duration = Duration::from_millis(25);

/// How long a generated code stays valid: shorter than the agent's default hour.
pub const TTL_SECONDS: u64 = 600;

/// The result of a code request: a code and its lifetime, or a `forbidden` status.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeView {
    /// `"ok"` or `"forbidden"`.
    pub status: &'static str,
    /// Empty unless `status` is `"ok"`.
    pub code: String,
    pub expires_in_seconds: u64,
    /// The JSON text the phone's QR scanner reads; it carries the live code, so `Debug` redacts it. Empty unless `status` is "ok".
    pub qr: String,
}

// `Debug` is written by hand, so formatting a value never prints the live code.
impl std::fmt::Debug for CodeView {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CodeView")
            .field("status", &self.status)
            .field(
                "code",
                &if self.code.is_empty() {
                    ""
                } else {
                    "<redacted>"
                },
            )
            .field("expires_in_seconds", &self.expires_in_seconds)
            .field("qr", &if self.qr.is_empty() { "" } else { "<redacted>" })
            .finish()
    }
}

/// Mints a code with the default lifetime on the agent whose data folder is `agent_dir`, over its local socket. A 403 is returned as `forbidden`; every other failure is an error.
pub async fn generate(agent_dir: &Path) -> Result<CodeView, AgentError> {
    generate_for(agent_dir, TTL_SECONDS).await
}

/// The lifetimes the settings offer, in seconds: two, five and ten minutes.
pub const LIFETIMES: [u64; 3] = [120, 300, 600];

/// Mints a code with a requested lifetime, limited to the allowed values; anything else uses the default.
pub async fn generate_for(agent_dir: &Path, ttl_seconds: u64) -> Result<CodeView, AgentError> {
    let r = generate_attempt(agent_dir, ttl_seconds).await;
    log_generation(&r);
    r
}

/// Returns the lifetime when it is one of LIFETIMES, else the default lifetime.
fn clamp_lifetime(ttl_seconds: u64) -> u64 {
    if LIFETIMES.contains(&ttl_seconds) {
        ttl_seconds
    } else {
        TTL_SECONDS
    }
}

async fn generate_attempt(agent_dir: &Path, ttl_seconds: u64) -> Result<CodeView, AgentError> {
    generate_inner(agent_dir, clamp_lifetime(ttl_seconds)).await
}

fn log_generation(r: &Result<CodeView, AgentError>) {
    match r {
        Ok(v) if v.status == "ok" => applog::info("pairing code generation: ok"),
        Ok(_) => applog::info("pairing code generation: refused by the agent"),
        Err(e) => applog::error(&format!("pairing code generation failed: {e}")),
    }
}

async fn generate_inner(agent_dir: &Path, ttl_seconds: u64) -> Result<CodeView, AgentError> {
    let body = serde_json::json!({ "ttlSeconds": ttl_seconds });
    let made = LocalClient::for_data_dir(agent_dir)
        .call_checked("POST", "/pairing/generate", Some(&body))
        .await
        .and_then(|v| {
            serde_json::from_value::<GeneratedCode>(v)
                .map_err(|e| AgentError::Local(format!("unexpected response: {e}")))
        });
    match made {
        Ok(g) if g.pairing_code.is_empty() => Err(AgentError::Local(
            "unexpected response: the agent sent no pairing code".into(),
        )),
        Ok(g) => {
            applog::register_secret(&g.pairing_code);
            let qr = if g.qr_payload.is_null() {
                String::new()
            } else {
                g.qr_payload.to_string()
            };
            applog::register_secret(&qr);
            Ok(CodeView {
                status: "ok",
                code: g.pairing_code,
                expires_in_seconds: g.expires_in_seconds,
                qr,
            })
        }
        Err(AgentError::Server {
            status: STATUS_FORBIDDEN,
            ..
        }) => Ok(CodeView {
            status: "forbidden",
            code: String::new(),
            expires_in_seconds: 0,
            qr: String::new(),
        }),
        Err(e) => Err(e),
    }
}

/// Ends the live pairing QR of the agent in `agent_dir` (`DELETE /pairing/qr`); it succeeds when none is live.
pub async fn close_qr(agent_dir: &Path) -> Result<(), AgentError> {
    let r = LocalClient::for_data_dir(agent_dir)
        .call_checked("DELETE", "/pairing/qr", None)
        .await
        .map(|_| ());
    match &r {
        Ok(()) => applog::debug("pairing QR closed"),
        Err(e) => applog::error(&format!("closing the pairing QR failed: {e}")),
    }
    r
}
/// A pairing code from the agent on this PC: over its local socket when the agent runs, otherwise through its command line. Any other failure is returned as it is.
pub async fn generate_on_this_pc(ttl_seconds: u64) -> Result<CodeView, AgentError> {
    let ttl_seconds = clamp_lifetime(ttl_seconds);
    let client = LocalClient::this_pc()?;
    match generate_attempt(client.data_dir(), ttl_seconds).await {
        Err(e) if LocalClient::cli_fallback_allowed(&e) => generate_local(ttl_seconds).await,
        r => {
            log_generation(&r);
            r
        }
    }
}

/// A pairing code from the agent on this PC, through its own `pair -json` command, which opens its data directly and needs no sign-in.
pub async fn generate_local(ttl_seconds: u64) -> Result<CodeView, AgentError> {
    let ttl_seconds = clamp_lifetime(ttl_seconds);
    let out = tokio::task::spawn_blocking(move || {
        let bin = local_agent_bin().ok_or_else(|| {
            AgentError::Local(
                "this PC has no RFE agent installed, so it cannot make a pairing code".into(),
            )
        })?;
        let args = ["pair", "-json", "-ttl", &format!("{ttl_seconds}s")].map(String::from);
        run_cli(&bin, &args, CLI_TIMEOUT)
    })
    .await
    .map_err(|e| AgentError::Local(e.to_string()))??;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr);
        let why = why.trim();
        return Err(AgentError::Local(if why.is_empty() {
            "the RFE agent on this PC could not make a pairing code".into()
        } else {
            why.to_string()
        }));
    }
    let g: crate::agent_client::GeneratedCode =
        serde_json::from_slice(&out.stdout).map_err(|_| {
            AgentError::Local(
                "the RFE agent on this PC is too old to make a pairing code; update it".into(),
            )
        })?;
    if g.pairing_code.is_empty() {
        return Err(AgentError::Local("the agent sent no pairing code".into()));
    }
    applog::register_secret(&g.pairing_code);
    let qr = g.qr_payload.to_string();
    applog::register_secret(&qr);
    Ok(CodeView {
        status: "ok",
        code: g.pairing_code,
        expires_in_seconds: g.expires_in_seconds,
        qr,
    })
}

/// Whether `args` is an allowed admin command, with every id and permission list checked so nothing can be passed as a flag.
fn admin_allowed(args: &[String]) -> bool {
    let word = |s: &str| {
        !s.is_empty()
            && s.len() <= 120
            && !s.starts_with('-')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-,".contains(c))
    };
    let on_off = |s: &str| matches!(s, "on" | "off");
    let app_id =
        |s: &str| s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    // A folder limit is a path (or empty to clear it); it must not look like a flag.
    let folder =
        |s: &str| s.len() <= 4096 && !s.starts_with('-') && !s.chars().any(char::is_control);
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["devices", "-json"] => true,
        ["revoke", id] | ["remove", id] => word(id),
        ["allow", id, list] => word(id) && word(list),
        ["apps", id, view, launch] => word(id) && on_off(view) && on_off(launch),
        ["readonly", id, v] => word(id) && on_off(v),
        ["jail", id, path] => word(id) && folder(path),
        ["apps-policy"] => true,
        ["apps-policy", "set", v, ids @ ..] => {
            on_off(v) && ids.len() <= 1000 && ids.iter().all(|i| app_id(i))
        }
        ["pair", "requests", "-json"] => true,
        ["pair", "accept", id, code] => {
            word(id) && code.len() == 8 && code.chars().all(|c| c.is_ascii_digit())
        }
        ["pair", "reject", id] => word(id),
        ["audit", "-json", "-n", n] => n.len() <= 3 && n.chars().all(|c| c.is_ascii_digit()),
        _ => false,
    }
}

/// Runs one allowed admin command on this PC and returns its output. Owner commands go over the local socket when the agent runs; the rest use the agent's command line.
pub async fn local_admin(args: Vec<String>) -> Result<String, AgentError> {
    if !admin_allowed(&args) {
        return Err(AgentError::Local("that command is not allowed".into()));
    }
    // Owner-only routes go over the local socket; the command line is used only when the agent is not running.
    if let Some(done) = admin_over_socket(&args).await {
        return done;
    }
    let out = tokio::task::spawn_blocking(move || {
        let bin = local_agent_bin()
            .ok_or_else(|| AgentError::Local("this PC has no RFE agent installed".into()))?;
        run_cli(&bin, &args, CLI_TIMEOUT)
    })
    .await
    .map_err(|e| AgentError::Local(e.to_string()))??;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr);
        let why = why.trim();
        return Err(AgentError::Local(if why.is_empty() {
            "the RFE agent could not do that".into()
        } else {
            why.to_string()
        }));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Runs an owner command over the local socket and returns the text the command line would print. `None` means the command line must be used: the command is not served there, or the agent is not running.
async fn admin_over_socket(args: &[String]) -> Option<Result<String, AgentError>> {
    let dir = crate::local_transport::agent_data_dir().ok()?;
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match words.as_slice() {
        ["pair", "requests", "-json"] => LocalClient::for_data_dir(&dir)
            .call_checked("GET", "/pair/requests", None)
            .await
            .map(|v| v.get("requests").cloned().unwrap_or_default().to_string()),
        ["pair", "accept", id, code] => {
            // Typed approval has no command-line form, so it never falls back.
            return Some(answered(
                crate::pair_inbox::approve_code(&dir, id, code).await,
            ));
        }
        ["pair", "reject", id] => answered(crate::pair_inbox::answer(&dir, id, false).await),
        ["apps-policy", "set", restricted, ids @ ..] => {
            let allowed: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
            crate::apps::set_policy(&dir, *restricted == "on", &allowed)
                .await
                .map(|p| serde_json::to_string(&p).unwrap_or_default())
        }
        _ => return None,
    };
    match done {
        Err(e) if LocalClient::cli_fallback_allowed(&e) => None,
        other => Some(other),
    }
}

/// What the command line would say for an answered pairing request.
fn answered(r: Result<crate::pair_inbox::Answer, AgentError>) -> Result<String, AgentError> {
    match r? {
        crate::pair_inbox::Answer::Done => Ok(String::new()),
        // The same words the command line prints.
        crate::pair_inbox::Answer::Gone => {
            Err(AgentError::Local("0 waiting requests match that id".into()))
        }
    }
}

/// Runs the agent program `bin` with `args` and returns its output, like `Command::output`, but stops it by process id after `timeout` and returns an error. Output is read on two threads while it runs, so a large output cannot block it.
fn run_cli(bin: &Path, args: &[String], timeout: Duration) -> Result<Output, AgentError> {
    let run_err =
        |e: std::io::Error| AgentError::Local(format!("could not run the RFE agent: {e}"));
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(run_err)?;
    /* A read error ends the capture early; what was read so far is kept, and the exit status still decides success. */
    let drain = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            buf
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as _));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as _));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(CLI_POLL),
            outcome => {
                /* Timed out, or the wait itself failed: stop the program by its recorded pid and reap it. The kill
                can fail only when the program just ended on its own, which is the outcome wanted anyway. */
                let _ = child.kill();
                let _ = child.wait();
                return Err(match outcome {
                    Err(e) => run_err(e),
                    _ => AgentError::Local(format!(
                        "the RFE agent did not answer within {} seconds and was stopped; try again",
                        timeout.as_secs_f64()
                    )),
                });
            }
        }
    };
    let join = |h: std::thread::JoinHandle<Vec<u8>>| h.join().unwrap_or_default();
    Ok(Output {
        status,
        stdout: join(out),
        stderr: join(err),
    })
}

/// Finds the agent program: `$RFE_AGENT_BIN`, else `rfe` or `rfe-agent` on the PATH, beside the app, in `~/.local/bin` or `/usr/bin`. Picks the first that answers `info -json`, else the first found; a program that answered is remembered.
fn local_agent_bin() -> Option<std::path::PathBuf> {
    if let Some(p) = std::env::var_os("RFE_AGENT_BIN").map(std::path::PathBuf::from) {
        if p.is_file() {
            return Some(p);
        }
    }
    let mut dirs: Vec<std::path::PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    /* The installed app keeps the agent beside itself (~/.local/opt/rfe-desktop/rfe), which is on no PATH. */
    if let Some(d) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_path_buf()))
    {
        dirs.push(d);
    }
    if let Some(h) = std::env::var_os("HOME") {
        dirs.push(std::path::PathBuf::from(h).join(".local/bin"));
    }
    dirs.push("/usr/bin".into());
    static VERIFIED: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
    {
        // The lock covers only the cached-path read; the probes below run without it.
        let verified = VERIFIED.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = verified.as_ref().filter(|p| p.is_file()) {
            return Some(p.clone());
        }
    }
    let found: Vec<std::path::PathBuf> = ["rfe", "rfe-agent"]
        .iter()
        .flat_map(|n| dirs.iter().map(move |d| d.join(n)))
        .filter(|p| p.is_file())
        .collect();
    let info = |p: &Path| {
        let args = ["info".to_string(), "-json".to_string()];
        run_cli(p, &args, CLI_TIMEOUT).is_ok_and(|o| o.status.success())
    };
    let (pick, answered) = pick_agent_bin(&found, info)?;
    if answered {
        *VERIFIED.lock().unwrap_or_else(|e| e.into_inner()) = Some(pick.clone());
    }
    Some(pick)
}

/// The first of `found` that `works` (true in the second place), else the first of them (false); none if
/// nothing was found.
fn pick_agent_bin(
    found: &[std::path::PathBuf],
    works: impl Fn(&Path) -> bool,
) -> Option<(std::path::PathBuf, bool)> {
    match found.iter().find(|p| works(p)) {
        Some(p) => Some((p.clone(), true)),
        None => found.first().map(|p| (p.clone(), false)),
    }
}

/// Tests the agent command line against `/bin/sh` stand-ins; the hung-program case is covered elsewhere.
#[cfg(all(test, unix))]
mod pairing_cli_tests {
    use super::run_cli;
    use std::path::Path;
    use std::time::Duration;

    fn sh(script: &str) -> Vec<String> {
        vec!["-c".into(), script.into()]
    }

    #[test]
    fn pairing_cli_returns_stdout_stderr_and_the_exit_status() {
        let out = run_cli(
            Path::new("/bin/sh"),
            &sh("printf out; printf err >&2; exit 3"),
            Duration::from_secs(10),
        )
        .unwrap();
        assert_eq!(out.status.code(), Some(3));
        assert_eq!(out.stdout, b"out");
        assert_eq!(out.stderr, b"err");
    }

    #[test]
    fn pairing_cli_output_larger_than_a_pipe_does_not_block_the_program() {
        let out = run_cli(
            Path::new("/bin/sh"),
            &sh("head -c 400000 /dev/zero; head -c 400000 /dev/zero >&2"),
            Duration::from_secs(10),
        )
        .unwrap();
        assert!(out.status.success());
        assert_eq!((out.stdout.len(), out.stderr.len()), (400_000, 400_000));
    }

    #[test]
    fn pairing_cli_that_cannot_start_says_so() {
        let e = run_cli(Path::new("/nonexistent/rfe"), &[], Duration::from_secs(1)).unwrap_err();
        assert!(
            format!("{e:?}").contains("could not run the RFE agent"),
            "{e:?}"
        );
    }
}

#[cfg(test)]
mod agent_bin_tests {
    use super::pick_agent_bin;
    use std::path::{Path, PathBuf};
    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn the_first_program_that_answers_is_used_even_when_an_earlier_one_does_not() {
        let found = paths(&["a/rfe-agent", "b/rfe-agent", "a/rfe"]);
        let works = |p: &Path| p != Path::new("a/rfe-agent");
        assert_eq!(
            pick_agent_bin(&found, works),
            Some((PathBuf::from("b/rfe-agent"), true))
        );
    }

    #[test]
    fn when_none_answers_the_first_one_found_is_the_fallback() {
        let found = paths(&["a/rfe-agent", "a/rfe"]);
        assert_eq!(
            pick_agent_bin(&found, |_| false),
            Some((PathBuf::from("a/rfe-agent"), false))
        );
        assert_eq!(pick_agent_bin(&[], |_| true), None);
    }

    #[test]
    fn a_program_is_not_asked_after_one_has_answered() {
        let found = paths(&["a/rfe-agent", "a/rfe"]);
        let asked = std::cell::RefCell::new(Vec::new());
        let works = |p: &Path| {
            asked.borrow_mut().push(p.to_path_buf());
            true
        };
        pick_agent_bin(&found, works);
        assert_eq!(asked.borrow().len(), 1);
    }
}

#[cfg(test)]
mod local_admin_tests {
    use super::admin_allowed;

    fn refused(args: &[&str]) -> bool {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        !admin_allowed(&args)
    }

    #[test]
    fn refuses_anything_that_is_not_a_listed_command() {
        assert!(refused(&["jail", "abc", "--data"]));
        assert!(refused(&["jail", "abc", "/a\nb"]));
        assert!(refused(&["readonly", "abc", "maybe"]));
        assert!(refused(&["apps", "abc", "on"]));
        assert!(refused(&["pair", "accept", "a b", "12345678"]));
        assert!(refused(&["pair", "accept", "abc"]));
        assert!(refused(&["pair", "accept", "abc", "-1234567"]));
        assert!(!refused(&["pair", "accept", "abc", "12345678"]));
        assert!(refused(&["audit", "-json", "-n", "99999"]));
        assert!(refused(&["setup"]));
        assert!(refused(&["devices", "-json", "-data", "/tmp"]));
    }

    #[test]
    fn apps_policy_takes_only_its_two_shapes() {
        let id = format!("app_{}", "a".repeat(64));
        assert!(!refused(&["apps-policy"]));
        assert!(!refused(&["apps-policy", "set", "on", &id]));
        assert!(refused(&["apps-policy", "set", "maybe"]));
        assert!(refused(&["apps-policy", "set", "on", "--data"]));
        assert!(refused(&["apps-policy", "-data", "/tmp"]));
    }

    #[test]
    fn refuses_an_id_or_list_that_starts_with_a_dash() {
        assert!(refused(&["revoke", "--help"]));
        assert!(refused(&["remove", "-x"]));
        assert!(refused(&["allow", "-x", "browse"]));
        assert!(refused(&["allow", "abc", "-browse"]));
        assert!(refused(&["apps", "--help", "on", "off"]));
        assert!(refused(&["readonly", "-x", "on"]));
        assert!(refused(&["jail", "-x", "/srv"]));
        assert!(refused(&["pair", "accept", "-x"]));
        assert!(refused(&["pair", "reject", "--help"]));
    }
}
