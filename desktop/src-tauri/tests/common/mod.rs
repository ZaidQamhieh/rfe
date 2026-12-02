//! Shared by the agent-backed integration tests: starts a throwaway `rfe` on a random
//! loopback port with its own data and roots directories. Set RFE_AGENT_BIN to a built agent.
#![allow(dead_code)]

use rfe_desktop_lib::agent_client::{normalize_fingerprint, AgentError};
use rfe_desktop_lib::identity::Identity;
use rfe_desktop_lib::secrets::MemoryStore;
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tempfile::TempDir;

pub fn agent_bin() -> PathBuf {
    PathBuf::from(std::env::var("RFE_AGENT_BIN").expect("set RFE_AGENT_BIN to a built rfe binary"))
}

/// A loopback port nobody is using, for an agent that is started a moment later. Asking the system
/// for port 0 and closing the socket again is not enough: under load the same number goes to the next
/// asker (another test's agent, or a client socket in the system's own range) before this agent has
/// bound it. Such an agent exits, and the test then talks to someone else's agent. So each call takes
/// the next number of a range the system never hands out by itself, and starts from a place that
/// depends on the process, so tests running side by side do not share numbers either.
pub fn free_port() -> u16 {
    use std::sync::atomic::{AtomicU32, Ordering};
    static NEXT: AtomicU32 = AtomicU32::new(0);
    const BASE: u32 = 12_000;
    const SPAN: u32 = 18_000; // below the system's range for outgoing sockets (32768 and up)
    let start = std::process::id().wrapping_mul(2_654_435_761) % SPAN;
    loop {
        let port = (BASE + (start + NEXT.fetch_add(1, Ordering::SeqCst)) % SPAN) as u16;
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
}

pub fn cli(args: &[&str]) -> String {
    let out = Command::new(agent_bin())
        .args(args)
        .output()
        .expect("run rfe");
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.status.success(), "rfe {args:?} failed: {text}");
    text
}

pub struct Agent {
    // Behind a lock because `add_user` restarts the agent through a shared reference.
    child: Mutex<Child>,
    data: TempDir,
    roots: TempDir,
    pub host: String,
    /// What the agent listens on.
    bind: String,
}

/// How long to wait for the local socket: short when an older release, which has none, is allowed.
pub fn socket_wait() -> Duration {
    if std::env::var_os("RFE_ALLOW_OLD_AGENT").is_some() {
        Duration::from_secs(2)
    } else {
        Duration::from_secs(20)
    }
}

/// Turns the "Add a central server" option on at this computer over the local socket (SR-16: sign-in and account
/// routes are off until the owner switches an option on). Retries until the socket answers.
pub fn open_account_option(data: &Path) {
    let sock = data.join("local").join("api.sock");
    let allow_old = std::env::var_os("RFE_ALLOW_OLD_AGENT").is_some();
    let deadline = Instant::now() + socket_wait();
    while !sock.exists() {
        if Instant::now() >= deadline {
            // An older release has no local socket: skip_without_local_socket decides the test's fate.
            assert!(allow_old, "the local socket never appeared at {sock:?}");
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let (st, body) = local_request(
        &data.to_string_lossy(),
        "PATCH",
        "/settings",
        Some(serde_json::json!({"addCentral": true})),
    );
    assert_eq!(st, 200, "turning the account option on failed: {body}");
}

/// Starts `rfe` on `host` with these data and roots folders and returns once it accepts connections.
fn spawn_agent(host: &str, data: &Path, roots: &Path) -> Child {
    let child = Command::new(agent_bin())
        .args(["-addr", host, "-name", "rfe-desktop-test"])
        .args(["-data", data.to_str().unwrap()])
        .args(["-roots", roots.to_str().unwrap()])
        // The agent shows a desktop notification for each pairing request through notify-send.
        // With no notify-send on its PATH and no session bus, a test never reaches the
        // owner's screen; tests answer requests with the CLI below.
        .env("PATH", "/nonexistent-rfe-test-path")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start rfe");
    let deadline = Instant::now() + Duration::from_secs(20);
    while TcpStream::connect(host).is_err() {
        assert!(Instant::now() < deadline, "agent did not start on {host}");
        std::thread::sleep(Duration::from_millis(100));
    }
    child
}

impl Agent {
    /// Starts an agent for one scenario file. The floor is written as min-client.json before the agent reads it (FR-12);
    /// accounts_off leaves both account options off, as on a fresh install (SR-16).
    pub fn start_for_scenario(port: u16, floor: Option<u32>, accounts_off: bool) -> Self {
        let data = TempDir::new().unwrap();
        let roots = TempDir::new().unwrap();
        if let Some(f) = floor {
            std::fs::write(
                data.path().join("min-client.json"),
                format!("{{\"minClientApiVersion\":{f}}}"),
            )
            .unwrap();
        }
        let host = format!("127.0.0.1:{port}");
        let child = spawn_agent(&host, data.path(), roots.path());
        if !accounts_off {
            open_account_option(data.path());
        }
        Agent {
            child: Mutex::new(child),
            data,
            roots,
            bind: host.clone(),
            host,
        }
    }

    pub fn start(port: u16) -> Self {
        let data = TempDir::new().unwrap();
        let roots = TempDir::new().unwrap();
        let host = format!("127.0.0.1:{port}");
        let child = spawn_agent(&host, data.path(), roots.path());
        open_account_option(data.path());
        Agent {
            child: Mutex::new(child),
            data,
            roots,
            bind: host.clone(),
            host,
        }
    }

    /// Like `start`, for a test that comes from several source addresses at once (the agent allows one live
    /// pairing request per source). `host` is the 127.0.0.1 address; `host_from(n)` is the same agent seen
    /// from source `n`.
    pub fn start_for_many_sources(port: u16) -> Self {
        Self::start(port)
    }

    /// The agent's address as seen from source `n`: 1 is 127.0.0.1 itself; any other n is 127.0.0.n, reached
    /// through a relay on this machine that opens its connections from that address. The whole 127.0.0.0/8
    /// block is loopback on Linux, so no root is needed. Panics (failing the test) when the source address
    /// cannot be bound. Call it inside a tokio runtime: the relay runs on it.
    pub fn host_from(&self, n: u8) -> String {
        if n <= 1 {
            return self.host.clone();
        }
        let source = Ipv4Addr::new(127, 0, 0, n);
        // Fail here, with the reason, rather than as a vague connection error later.
        if let Err(e) = TcpListener::bind((source, 0)) {
            panic!("cannot bind the source address {source} for the test client: {e}");
        }
        let agent: SocketAddr = self.host.parse().unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let socket = tokio::net::TcpSocket::new_v4().unwrap();
                    socket
                        .bind(SocketAddr::new(source.into(), 0))
                        .unwrap_or_else(|e| panic!("cannot bind the source address {source}: {e}"));
                    let mut upstream = socket
                        .connect(agent)
                        .await
                        .unwrap_or_else(|e| panic!("relay from {source} to {agent}: {e}"));
                    // The bytes pass untouched, so the client still sees the agent's own pinned certificate.
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                });
            }
        });
        format!("127.0.0.1:{port}")
    }

    /// The roots folder the agent serves (scenario files name it as {root}).
    pub fn roots(&self) -> &Path {
        self.roots.path()
    }

    pub fn dir(&self) -> &str {
        self.data.path().to_str().unwrap()
    }

    /// Creates a login account. `rfe adduser` takes the data-directory lock and exits 76 while an agent
    /// holds it, so the agent is stopped for the command and started again on the same port and data
    /// (its certificate and everything stored stay as they were).
    pub fn add_user(&self, user: &str, password: &str) {
        let mut child = self.child.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = child.kill();
        let _ = child.wait();
        cli(&["adduser", "-password", password, "-data", self.dir(), user]);
        *child = spawn_agent(&self.bind, self.data.path(), self.roots.path());
        // SR-16: sign-in over HTTPS needs the account option on; the owner switches it on at this computer.
        let (st, body) = self.local(
            "PATCH",
            "/settings",
            Some(serde_json::json!({"addCentral": true})),
        );
        assert_eq!(st, 200, "turning the account option on failed: {body}");
    }

    /// One request to the agent's local socket (`<data dir>/local/api.sock`): plain HTTP/1.1, no token,
    /// served only to the same OS user. Returns the status and the JSON body (`Null` when it has none).
    pub fn local(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        local_request(self.dir(), method, path, body)
    }

    /// Opens the owner's pairing dialog (S1: a pair request is taken only while it is open).
    pub fn open_pairing_dialog(&self) {
        let (st, body) = self.local("POST", "/pairing/generate", None);
        assert_eq!(st, 200, "opening the pairing dialog failed: {body}");
    }

    /// Ground truth: the fingerprint the agent itself reports.
    pub fn status_fingerprint(&self) -> String {
        let v: Value =
            serde_json::from_str(&cli(&["pair", "-json", "-data", self.dir()])).expect("pair json");
        normalize_fingerprint(
            v["qrPayload"]["certFingerprint"]
                .as_str()
                .expect("fingerprint"),
        )
    }

    /// A fresh one-time pairing code, as `rfe pair` prints it on its first line.
    pub fn pair_code(&self) -> String {
        let mint = || -> Value {
            serde_json::from_str(&cli(&["pair", "-json", "-data", self.dir()])).expect("pair json")
        };
        let mut v = mint();
        // An agent with no account mints an owner code; a device code needs an account to exist.
        if v["qrPayload"]["username"]
            .as_str()
            .is_some_and(|u| !u.is_empty())
        {
            self.add_user("codeowner", "pw-for-device-codes");
            v = mint();
        }
        v["pairingCode"].as_str().expect("a code").to_string()
    }

    /// `rfe pair requests`: one line per waiting request, with its match code.
    pub fn pair_requests_cli(&self) -> String {
        let v: Value =
            serde_json::from_str(&cli(&["pair", "requests", "-json", "-data", self.dir()]))
                .expect("requests json");
        let list = v.as_array().expect("an array");
        if list.is_empty() {
            return "No pairing requests waiting.".to_string();
        }
        list.iter()
            .map(|r| {
                format!(
                    "{}  {}  from {}  match code {}\n",
                    &r["id"].as_str().unwrap()[..8],
                    r["label"].as_str().unwrap(),
                    r["remoteIp"].as_str().unwrap_or(""),
                    r["matchCode"].as_str().unwrap()
                )
            })
            .collect()
    }

    /// The match code the agent shows the owner for the (only) waiting request.
    pub fn waiting_match_code(&self) -> String {
        let out = self.pair_requests_cli();
        let line = out
            .lines()
            .find(|l| l.contains("match code"))
            .unwrap_or_else(|| panic!("no waiting request: {out}"));
        line.rsplit("match code").next().unwrap().trim().to_string()
    }

    /// Answers the only waiting request, as the owner would.
    pub fn answer_pair_request(&self, approve: bool) {
        let verb = if approve { "accept" } else { "reject" };
        cli(&["pair", verb, "-data", self.dir()]);
    }

    /// Whether this agent has approve-on-PC with the commit-then-reveal nonce (`/pair/request/{id}/reveal`):
    /// a newer agent answers with a JSON error body, an older one with a bare-text 404.
    pub async fn supports_pair_request(&self) -> bool {
        let raw = Raw::new(&self.host);
        let resp = raw
            .http
            .post(format!("{}/pair/request/probe/reveal", raw.base))
            .json(&serde_json::json!({}))
            .send()
            .await
            .unwrap();
        resp.headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("application/json"))
    }

    /// For tests of approve-on-PC: `true` when the agent can do it. An older agent fails the test
    /// unless RFE_ALLOW_OLD_AGENT is set, which the previous-release CI job sets on purpose, so a
    /// missing feature can never pass silently in the main job.
    /// True when this agent has no local socket (only an older release lacks one). Under RFE_ALLOW_OLD_AGENT the
    /// test is skipped; otherwise a missing socket fails it.
    pub fn skip_without_local_socket(&self) -> bool {
        let sock = self.data.path().join("local").join("api.sock");
        let deadline = Instant::now() + socket_wait();
        while !sock.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if sock.exists() {
            return false;
        }
        assert!(
            std::env::var_os("RFE_ALLOW_OLD_AGENT").is_some(),
            "this agent has no local socket; set RFE_ALLOW_OLD_AGENT=1 to test an older release"
        );
        eprintln!("skipped: agent has no local socket");
        true
    }

    pub async fn require_pair_request(&self) -> bool {
        let socket = self.data.path().join("local").join("api.sock").exists();
        if socket && self.supports_pair_request().await {
            return true;
        }
        assert!(
            std::env::var_os("RFE_ALLOW_OLD_AGENT").is_some(),
            "this agent has no /pair/request or local socket; set RFE_ALLOW_OLD_AGENT=1 to test an older release"
        );
        eprintln!("skipped: agent has no /pair/request or local socket");
        false
    }

    /// Blocks a device on the agent, as the owner would at the PC.
    pub fn revoke_cli(&self, device_id: &str) {
        cli(&["revoke", "-data", self.dir(), device_id]);
    }

    /// Deletes a device row on the agent.
    pub fn remove_cli(&self, device_id: &str) {
        cli(&["remove", "-data", self.dir(), device_id]);
    }

    pub fn devices_cli(&self) -> String {
        let v: Value = serde_json::from_str(&cli(&["devices", "-json", "-data", self.dir()]))
            .expect("devices json");
        if v.as_array().is_some_and(|l| l.is_empty()) {
            return "No paired devices.\n".to_string();
        }
        v.as_array()
            .expect("an array")
            .iter()
            .map(|d| {
                format!(
                    "{}  {}  {}  {}\n",
                    d["id"].as_str().unwrap(),
                    d["label"].as_str().unwrap_or(""),
                    if d["revoked"].as_bool().unwrap_or(false) {
                        "revoked"
                    } else {
                        "active"
                    },
                    if d["readOnly"].as_bool().unwrap_or(false) {
                        "read-only"
                    } else {
                        "read-write"
                    }
                )
            })
            .collect()
    }

    pub fn audit_cli(&self) -> String {
        let v: Value =
            serde_json::from_str(&cli(&["audit", "-json", "-n", "200", "-data", self.dir()]))
                .expect("audit json");
        v.as_array()
            .expect("an array")
            .iter()
            .map(|e| {
                let mut line = String::new();
                if let Some(o) = e.as_object() {
                    for (k, val) in o {
                        line.push_str(&format!(
                            "{k}={} ",
                            val.as_str()
                                .map(str::to_string)
                                .unwrap_or_else(|| val.to_string())
                        ));
                    }
                }
                line.push('\n');
                line
            })
            .collect()
    }

    pub fn stop(mut self) -> TempDir {
        let child = self.child.get_mut().unwrap_or_else(PoisonError::into_inner);
        let _ = child.kill();
        let _ = child.wait();
        // keep the data dir alive for the caller by moving it out
        std::mem::replace(&mut self.data, TempDir::new().unwrap())
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        let child = self.child.get_mut().unwrap_or_else(PoisonError::into_inner);
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// One HTTP/1.1 request over the Unix socket `<data dir>/local/api.sock`, std only. The path is under
/// `/v1`. A request body is sent as JSON. Returns the status code and the parsed JSON body (`Null`
/// when the answer has none).
pub fn local_request(
    data_dir: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let sock = Path::new(data_dir).join("local").join("api.sock");
    let mut stream = UnixStream::connect(&sock).unwrap_or_else(|e| panic!("connect {sock:?}: {e}"));
    let io_timeout = Some(Duration::from_secs(10));
    stream.set_read_timeout(io_timeout).unwrap();
    stream.set_write_timeout(io_timeout).unwrap();
    let payload = body.map(|b| b.to_string()).unwrap_or_default();
    let mut request = format!(
        "{method} /v1{path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAccept: application/json\r\n"
    );
    if !payload.is_empty() {
        request.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            payload.len()
        ));
    }
    request.push_str("\r\n");
    request.push_str(&payload);
    stream.write_all(request.as_bytes()).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .unwrap_or_else(|| panic!("no header end in {:?}", String::from_utf8_lossy(&raw)));
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let mut body = raw[split + 4..].to_vec();
    let status: u16 = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| panic!("bad status line in {head:?}"));
    if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        body = dechunk(&body);
    }
    let json = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body)
            .unwrap_or_else(|e| panic!("{e}: {:?}", String::from_utf8_lossy(&body)))
    };
    (status, json)
}

/// Joins the pieces of an HTTP/1.1 chunked body: each is a hex size line, that many bytes, a CRLF.
fn dechunk(mut rest: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let eol = rest
            .windows(2)
            .position(|w| w == b"\r\n")
            .expect("chunk size line");
        let size = usize::from_str_radix(
            std::str::from_utf8(&rest[..eol])
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .trim(),
            16,
        )
        .expect("chunk size");
        rest = &rest[eol + 2..];
        if size == 0 {
            return out;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

pub struct Raw {
    pub http: reqwest::Client,
    pub base: String,
}

impl Raw {
    /// Plain HTTPS to the agent, trusting any certificate: the tests build requests the app never
    /// would (a replayed nonce, a wrong signature) to make the agent refuse them.
    pub fn new(host: &str) -> Self {
        Self {
            http: reqwest::Client::builder()
                .danger_accept_invalid_certs(true)
                .build()
                .unwrap(),
            base: format!("https://{host}/v1"),
        }
    }

    pub async fn nonce(&self) -> String {
        let v: Value = self
            .http
            .post(format!("{}/auth/challenge", self.base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        v["nonce"].as_str().unwrap().to_string()
    }

    /// The agent's refusal as the app would see it.
    pub async fn refused(&self, path: &str, body: Value) -> AgentError {
        if path == "/login" {
            std::thread::sleep(std::time::Duration::from_millis(2100));
        }
        let resp = self
            .http
            .post(format!("{}{path}", self.base))
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = resp.status().as_u16();
        assert!(status >= 400, "{path} unexpectedly succeeded: {status}");
        let v: Value = resp.json().await.unwrap();
        AgentError::Server {
            status,
            code: v["code"].as_str().unwrap_or_default().to_string(),
            message: v["message"].as_str().unwrap_or_default().to_string(),
        }
    }

    /// Like `refused`, as a paired device presenting its bearer token.
    pub async fn refused_as(&self, token: &str, path: &str, body: Value) -> AgentError {
        let resp = self
            .http
            .post(format!("{}{path}", self.base))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = resp.status().as_u16();
        assert!(status >= 400, "{path} unexpectedly succeeded: {status}");
        let v: Value = resp.json().await.unwrap();
        AgentError::Server {
            status,
            code: v["code"].as_str().unwrap_or_default().to_string(),
            message: v["message"].as_str().unwrap_or_default().to_string(),
        }
    }

    /// A DELETE as a paired device with its bearer token: the status and the JSON answer.
    pub async fn delete_as(&self, token: &str, path: &str, body: Value) -> (u16, Value) {
        let resp = self
            .http
            .delete(format!("{}{path}", self.base))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = resp.status().as_u16();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        (status, v)
    }

    /// One request with an optional bearer token and JSON body: the status and the JSON answer (Null when empty).
    pub async fn call(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        let m = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let mut req = self.http.request(m, format!("{}{path}", self.base));
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await.unwrap();
        let status = resp.status().as_u16();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        (status, v)
    }

    pub async fn ok(&self, path: &str, body: Value) {
        // Each /login is a check of the account; the FR-20 gate refuses one that follows within 2 s.
        if path == "/login" {
            std::thread::sleep(std::time::Duration::from_millis(2100));
        }
        let resp = self
            .http
            .post(format!("{}{path}", self.base))
            .json(&body)
            .send()
            .await
            .unwrap();
        assert!(resp.status().is_success(), "{path}: {}", resp.status());
    }
}

pub fn identity() -> (Identity, TempDir) {
    let dir = TempDir::new().unwrap();
    let id = Identity::load_or_create(dir.path(), &MemoryStore::default()).unwrap();
    (id, dir)
}

/// `true` when the agent under test is expected to have the feature a test is about to check.
/// The previous-release CI job sets RFE_ALLOW_OLD_AGENT on purpose and a feature that release
/// lacks is then skipped with a note; without the flag the check always runs, so a missing
/// feature can never pass silently in the main job.
pub fn modern(feature: &str) -> bool {
    if std::env::var_os("RFE_ALLOW_OLD_AGENT").is_some() {
        eprintln!("skipped (older agent): {feature}");
        return false;
    }
    true
}
