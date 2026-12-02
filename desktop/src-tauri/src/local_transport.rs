//! The desktop's line to the agent on this PC: plain HTTP/1.1 over the agent's local socket, or a named pipe on Windows.
//! The agent knows the caller as its own OS user, so no token is sent. Owner-only routes are reached only this way; remote PCs use the pinned client.
//! Before an operation the agent's `/health` must list the `local-api` feature; the answer is cached briefly and read with a one-second limit.

use crate::agent_client::{AgentError, REQUEST_TIMEOUT};
use crate::health::Health;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The `/health` feature that says the agent serves the local socket's routes.
pub const LOCAL_API_FEATURE: &str = "local-api";

/// How long the feature check may take; it runs before an operation the owner just asked for.
pub const GATE_TIMEOUT: Duration = Duration::from_secs(1);

/// How long a successful feature check is trusted before the agent is asked again.
const GATE_TTL: Duration = Duration::from_secs(30);

/// The agent answered, but without the `local-api` feature: it is older than this app.
pub const MSG_AGENT_TOO_OLD: &str = "The RFE agent on this PC is too old for this app (it does not offer the local-api feature). Update the agent on this PC.";

/// The agent refused this app's version (426 `CLIENT_TOO_OLD`): the app is older than the agent allows.
pub const MSG_DESKTOP_TOO_OLD: &str =
    "This desktop app is too old for the RFE agent on this PC. Update the desktop app.";

/// No socket file where the agent would make one: the agent is stopped, or older than the socket.
pub const MSG_NO_SOCKET: &str = "The RFE agent on this PC is not running (it has no local socket). Start it, or update it if it is an old version.";

/// The socket or pipe exists, but the agent did not answer within the connect timeout: it is busy, not stopped.
pub const MSG_AGENT_BUSY: &str =
    "The RFE agent on this PC is busy and did not answer in time. Wait a moment and try again.";

/// A platform with neither Unix sockets nor Windows named pipes cannot reach the agent's local channel.
pub const MSG_PIPE_NOT_BUILT: &str = "the Windows local pipe is not built yet";

/// The `host` value that names the agent on this PC, as opposed to a saved computer's id.
pub const THIS_PC_HOST: &str = "this-pc";

/// Owner-only routes cannot be reached for another computer from here.
pub const MSG_OTHER_COMPUTER: &str = "This can only be approved or changed on that computer itself: the agent serves it only to the person at its own PC. Approve or change this on that computer.";

/// Whether a `host` argument names this PC: none, empty or [`THIS_PC_HOST`]. Any other text is another computer's id.
pub fn is_this_pc(host: Option<&str>) -> bool {
    host.map(str::trim)
        .is_none_or(|h| h.is_empty() || h == THIS_PC_HOST)
}

/// Ok when `host` is this PC; otherwise the error to show for an owner-only command aimed at another computer.
pub fn require_this_pc(host: Option<&str>) -> Result<(), String> {
    if is_this_pc(host) {
        Ok(())
    } else {
        Err(MSG_OTHER_COMPUTER.to_string())
    }
}

/// The agent's data folder, resolved the way the agent itself does: `$RFE_DATA_DIR`, else `.rfe` in the home folder.
pub fn agent_data_dir() -> Result<PathBuf, AgentError> {
    if let Some(d) = std::env::var_os("RFE_DATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(d));
    }
    ["HOME", "USERPROFILE"]
        .iter()
        .find_map(|k| std::env::var_os(k).filter(|h| !h.is_empty()))
        .map(|h| PathBuf::from(h).join(".rfe"))
        .ok_or_else(|| AgentError::Local("cannot find this PC's home folder".into()))
}

/// Where the agent of `data_dir` serves the local API.
pub fn socket_path(data_dir: &Path) -> PathBuf {
    data_dir.join("local").join("api.sock")
}

/// The client for the agent on this PC; it holds only the socket path and opens a connection per request.
#[derive(Debug, Clone)]
pub struct LocalClient {
    data_dir: PathBuf,
    socket: PathBuf,
}

impl LocalClient {
    /// The client for the agent whose data folder is `data_dir`.
    pub fn for_data_dir(data_dir: &Path) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
            socket: socket_path(data_dir),
        }
    }

    /// The client for the agent on this PC, found from its default data folder.
    pub fn this_pc() -> Result<Self, AgentError> {
        Ok(Self::for_data_dir(&agent_data_dir()?))
    }

    /// The data folder this client talks to.
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Whether the agent is not running here: it has no socket, or the socket file is stale (nothing listens).
    pub fn agent_not_running(e: &AgentError) -> bool {
        matches!(e, AgentError::Local(m) if m == MSG_NO_SOCKET)
    }

    /// Whether the agent's command line may be used instead: the agent is not running, or this build cannot reach the socket. Other failures are returned as they are.
    pub fn cli_fallback_allowed(e: &AgentError) -> bool {
        Self::agent_not_running(e) || matches!(e, AgentError::Local(m) if m == MSG_PIPE_NOT_BUILT)
    }

    /// Whether a socket file exists. A file can be left behind by a stopped agent, so this alone does not show that it is running.
    pub fn socket_exists(&self) -> bool {
        self.socket.exists()
    }

    /// Sends one request to `/v1{path}`. Returns the JSON body (`Null` when none) or the agent's `{code, message}` error. No feature check is made.
    pub async fn call(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, AgentError> {
        self.send(method, path, body, REQUEST_TIMEOUT).await
    }

    /// Sends one request after confirming the agent offers the `local-api` feature.
    pub async fn call_checked(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, AgentError> {
        self.check_local_api().await?;
        self.call(method, path, body).await
    }

    /// Refuses unless the agent lists `local-api` in its `/health`. A pass is remembered briefly; a refusal or failure is not.
    pub async fn check_local_api(&self) -> Result<(), AgentError> {
        let seen = gate_cache();
        let fresh = |t: &Instant| t.elapsed() < GATE_TTL;
        if seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&self.socket)
            .is_some_and(fresh)
        {
            return Ok(());
        }
        let health: Health =
            serde_json::from_value(self.send("GET", "/health", None, GATE_TIMEOUT).await?)
                .map_err(|e| AgentError::Local(format!("unexpected response: {e}")))?;
        if !health.supports(LOCAL_API_FEATURE) {
            return Err(AgentError::Local(MSG_AGENT_TOO_OLD.into()));
        }
        seen.lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(self.socket.clone(), Instant::now());
        Ok(())
    }

    async fn send(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
        timeout: Duration,
    ) -> Result<Value, AgentError> {
        let payload = body.map(Value::to_string);
        let exchange = imp::exchange(self, method, format!("/v1{path}"), payload);
        let (status, bytes) = tokio::time::timeout(timeout, exchange)
            .await
            .map_err(|_| {
                AgentError::Local(format!(
                    "the RFE agent on this PC did not answer within {} s; try again",
                    timeout.as_secs_f64()
                ))
            })??;
        decode(status, &bytes)
    }
}

/// The error body every non-success answer carries.
#[derive(Deserialize, Default)]
#[serde(default)]
struct ErrorBody {
    code: String,
    message: String,
}

/// The JSON of a success, or the agent's error for any other status.
fn decode(status: u16, bytes: &[u8]) -> Result<Value, AgentError> {
    if (200..300).contains(&status) {
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        return serde_json::from_slice(bytes)
            .map_err(|e| AgentError::Local(format!("unexpected response: {e}")));
    }
    match serde_json::from_slice::<ErrorBody>(bytes) {
        Ok(e) if status == 426 && e.code == "CLIENT_TOO_OLD" => {
            Err(AgentError::Local(MSG_DESKTOP_TOO_OLD.into()))
        }
        Ok(e) if !e.code.is_empty() => Err(AgentError::Server {
            status,
            code: e.code,
            message: e.message,
        }),
        _ => Err(AgentError::Server {
            status,
            code: format!("HTTP_{status}"),
            message: "the agent returned an unexpected error".into(),
        }),
    }
}

/// Sockets whose feature check passed, and when.
fn gate_cache() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
/// Sends one request over an open connection and reads the answer.
#[cfg(any(unix, windows))]
mod wire {
    use super::*;
    use crate::agent_client::{
        CLIENT_VERSION, CLIENT_VERSION_HEADER, MAX_ERROR_BODY, MAX_JSON_BODY,
    };
    use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
    use hyper::body::Bytes;
    use hyper_util::rt::TokioIo;
    use tokio::io::{AsyncRead, AsyncWrite};

    pub(super) fn io_err(what: &str, e: &dyn std::fmt::Display) -> AgentError {
        AgentError::Local(format!("{what}: {e}"))
    }

    /// Sends one HTTP/1.1 request over `stream` (JSON when there is a body) and returns the status and the whole answer; an answer over the size limit is refused.
    pub(super) async fn exchange_over<S>(
        stream: S,
        method: &str,
        target: String,
        body: Option<String>,
    ) -> Result<(u16, Vec<u8>), AgentError>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .map_err(|e| io_err("the RFE agent on this PC could not be reached", &e))?;
        // The connection driver ends with the answer; a failure on the wire is reported by the request itself.
        let _driver = AbortOnDrop(tokio::spawn(async move {
            let _ = conn.await;
        }));
        let mut request = hyper::Request::builder()
            .method(method)
            .uri(target)
            .header(hyper::header::HOST, "localhost")
            .header(hyper::header::CONNECTION, "close")
            .header(hyper::header::ACCEPT, "application/json")
            .header(CLIENT_VERSION_HEADER, CLIENT_VERSION);
        if body.is_some() {
            request = request.header(hyper::header::CONTENT_TYPE, "application/json");
        }
        let request = request
            .body(Full::new(Bytes::from(body.unwrap_or_default())))
            .map_err(|e| AgentError::Local(format!("bad local request: {e}")))?;
        let outcome = async {
            let resp = sender
                .send_request(request)
                .await
                .map_err(|e| io_err("the RFE agent on this PC did not answer", &e))?;
            let status = resp.status().as_u16();
            let max = if resp.status().is_success() {
                MAX_JSON_BODY
            } else {
                MAX_ERROR_BODY
            };
            let bytes = Limited::new(resp.into_body(), max)
                .collect()
                .await
                .map_err(|e| {
                    if e.downcast_ref::<LengthLimitError>().is_some() {
                        AgentError::Local(
                            "unexpected response: the agent sent more data than this app accepts"
                                .into(),
                        )
                    } else {
                        io_err("the RFE agent on this PC did not finish its answer", &e)
                    }
                })?
                .to_bytes();
            Ok((status, bytes.to_vec()))
        }
        .await;
        outcome
    }

    /// Stops the connection driver when dropped, whether the request ends with an answer, an error, or a time limit.
    struct AbortOnDrop(tokio::task::JoinHandle<()>);

    impl Drop for AbortOnDrop {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
}

#[cfg(unix)]
mod imp {
    use super::*;
    use crate::agent_client::CONNECT_TIMEOUT;
    use std::io::ErrorKind;

    /// Opens the agent's Unix socket and sends one request over it.
    pub(super) async fn exchange(
        client: &LocalClient,
        method: &str,
        target: String,
        body: Option<String>,
    ) -> Result<(u16, Vec<u8>), AgentError> {
        let stream = tokio::time::timeout(
            CONNECT_TIMEOUT,
            tokio::net::UnixStream::connect(&client.socket),
        )
        .await
        .map_err(|_| AgentError::Local(MSG_AGENT_BUSY.into()))?
        .map_err(|e| match e.kind() {
            // No file, or a file nobody listens on (a stopped agent leaves it behind): not running.
            ErrorKind::NotFound | ErrorKind::ConnectionRefused => {
                AgentError::Local(MSG_NO_SOCKET.into())
            }
            _ => wire::io_err("the RFE agent on this PC could not be reached", &e),
        })?;
        wire::exchange_over(stream, method, target, body).await
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::agent_client::CONNECT_TIMEOUT;
    use crate::pipe_identity::{pipe_name, same_user, sid_text, MSG_PIPE_OTHER_USER};
    use std::io::ErrorKind;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
    use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_PIPE_BUSY};
    use windows_sys::Win32::Security::{
        GetLengthSid, GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    /// SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION: the pipe is opened so the server may read this app's
    /// identity but never act as it. At the anonymous level the agent could not identify this app at all.
    const IDENTIFICATION_LEVEL: u32 = 0x0010_0000 | 0x0001_0000;

    /// How long to wait before trying a busy pipe again (the agent has no free instance for a moment).
    const BUSY_RETRY: Duration = Duration::from_millis(50);

    /// The pipe of the agent of `data_dir` as seen from this user: its name carries this process's user SID.
    pub fn own_pipe_name(data_dir: &Path) -> Result<String, AgentError> {
        let sid = token_user_sid(&process_token()?)
            .map_err(|e| AgentError::Local(format!("cannot read this PC user's identity: {e}")))?;
        let dir = data_dir
            .to_str()
            .ok_or_else(|| AgentError::Local("the agent's data folder is not valid text".into()))?;
        sid_text(&sid)
            .and_then(|text| pipe_name(&text, dir))
            .ok_or_else(|| AgentError::Local("cannot read this PC user's identity".into()))
    }

    /// Opens the agent's pipe at identification level, checks that its server runs as this user, and only then sends one request. Otherwise it returns an error and sends nothing.
    pub(super) async fn exchange(
        client: &LocalClient,
        method: &str,
        target: String,
        body: Option<String>,
    ) -> Result<(u16, Vec<u8>), AgentError> {
        let name = own_pipe_name(&client.data_dir)?;
        let pipe = tokio::time::timeout(CONNECT_TIMEOUT, open_pipe(&name))
            .await
            .map_err(|_| AgentError::Local(MSG_AGENT_BUSY.into()))??;
        verify_server(&pipe)?;
        wire::exchange_over(pipe, method, target, body).await
    }

    /// Opens `name` as a client, waiting while every instance is busy. A pipe that does not exist is "not running".
    async fn open_pipe(name: &str) -> Result<NamedPipeClient, AgentError> {
        loop {
            let mut options = ClientOptions::new();
            options.security_qos_flags(IDENTIFICATION_LEVEL);
            match options.open(name) {
                Ok(pipe) => return Ok(pipe),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                    tokio::time::sleep(BUSY_RETRY).await
                }
                Err(e) if e.kind() == ErrorKind::NotFound => {
                    return Err(AgentError::Local(MSG_NO_SOCKET.into()))
                }
                Err(e) => {
                    return Err(wire::io_err(
                        "the RFE agent on this PC could not be reached",
                        &e,
                    ))
                }
            }
        }
    }

    /// Refuses unless the process that created the pipe behind `pipe` runs as this process's user. Every value that
    /// cannot be read refuses too.
    fn verify_server(pipe: &NamedPipeClient) -> Result<(), AgentError> {
        let refused = || AgentError::Local(MSG_PIPE_OTHER_USER.into());
        let own = token_user_sid(&process_token()?).map_err(|_| refused())?;
        let server = server_token(pipe.as_raw_handle())
            .and_then(|token| token_user_sid(&token))
            .map_err(|_| refused())?;
        if same_user(&server, &own) {
            Ok(())
        } else {
            Err(refused())
        }
    }

    /// The access token of this process, opened for reading.
    fn process_token() -> Result<OwnedHandle, AgentError> {
        let mut token: RawHandle = std::ptr::null_mut();
        // SAFETY: GetCurrentProcess is a pseudo handle that needs no closing; `token` is a valid out pointer.
        let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        owned(ok, token)
            .map_err(|e| AgentError::Local(format!("cannot read this PC user's identity: {e}")))
    }

    /// The access token of the process that created the pipe whose client end is `pipe`.
    fn server_token(pipe: RawHandle) -> std::io::Result<OwnedHandle> {
        let mut pid = 0u32;
        // SAFETY: `pipe` is the live handle of the connected client end; `pid` is a valid out pointer.
        if unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: plain call; the returned handle (null on failure) is owned below.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        let process = owned(i32::from(!process.is_null()), process)?;
        let mut token: RawHandle = std::ptr::null_mut();
        // SAFETY: `process` is a live process handle; `token` is a valid out pointer.
        let ok = unsafe { OpenProcessToken(process.as_raw_handle(), TOKEN_QUERY, &mut token) };
        owned(ok, token)
    }

    /// Takes ownership of `handle` (closed on drop) when the call that produced it succeeded (`ok` is not 0).
    fn owned(ok: i32, handle: RawHandle) -> std::io::Result<OwnedHandle> {
        if ok == 0 || handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: the call succeeded, so `handle` is a new open handle nobody else owns.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    /// The bytes of the user SID in `token`.
    fn token_user_sid(token: &OwnedHandle) -> std::io::Result<Vec<u8>> {
        let handle = token.as_raw_handle();
        let mut needed = 0u32;
        // SAFETY: a size query: no buffer, `needed` is a valid out pointer.
        unsafe { GetTokenInformation(handle, TokenUser, std::ptr::null_mut(), 0, &mut needed) };
        let size_error = std::io::Error::last_os_error();
        if needed == 0 || size_error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) {
            return Err(size_error);
        }
        // u64 elements keep the buffer aligned for the TOKEN_USER the call writes into it.
        let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
        // SAFETY: `buf` holds at least `needed` bytes and is suitably aligned.
        let ok = unsafe {
            GetTokenInformation(
                handle,
                TokenUser,
                buf.as_mut_ptr().cast(),
                needed,
                &mut needed,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: on success the buffer starts with a TOKEN_USER whose SID points into the same buffer.
        let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid };
        // SAFETY: `sid` is the valid SID just read.
        let len = unsafe { GetLengthSid(sid) } as usize;
        // SAFETY: the SID lies inside `buf` and is `len` bytes long.
        Ok(unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), len) }.to_vec())
    }
}

#[cfg(not(any(unix, windows)))]
mod imp {
    use super::*;
    /// A platform with neither Unix sockets nor Windows pipes has no way to reach the agent's local channel.
    pub(super) async fn exchange(
        _client: &LocalClient,
        _method: &str,
        _target: String,
        _body: Option<String>,
    ) -> Result<(u16, Vec<u8>), AgentError> {
        Err(AgentError::Local(MSG_PIPE_NOT_BUILT.into()))
    }
}

#[cfg(windows)]
pub use imp::own_pipe_name;
