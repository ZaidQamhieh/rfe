//! The Windows named-pipe connector against a real pipe (src/local_transport.rs). NEEDS A WINDOWS RUN: nothing here
//! runs on another platform, and on the Linux development machine it is only compile-checked
//! (`cargo check --tests --target x86_64-pc-windows-gnu`). Passing it on Windows is a release gate (FR-15).
#![cfg(windows)]

use rfe_desktop_lib::agent_client::AgentError;
use rfe_desktop_lib::local_transport::{own_pipe_name, LocalClient, MSG_NO_SOCKET};
use tempfile::TempDir;
use tokio::net::windows::named_pipe::ServerOptions;

/// A stand-in agent: the first instance of the pipe of `dir`, rejecting remote clients like the real one, which
/// answers one request with `{}` and closes. Runs as the user of this test, so the server check must pass.
fn serve_one(dir: &TempDir) -> tokio::task::JoinHandle<()> {
    let name = own_pipe_name(dir.path()).unwrap();
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(name)
        .unwrap();
    tokio::spawn(async move {
        server.connect().await.unwrap();
        let mut request = Vec::new();
        let mut buf = [0u8; 1024];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            server.readable().await.unwrap();
            match server.try_read(&mut buf) {
                Ok(0) => return,
                Ok(n) => request.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(e) => panic!("{e}"),
            }
        }
        let answer = b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
        let mut sent = 0;
        while sent < answer.len() {
            server.writable().await.unwrap();
            match server.try_write(&answer[sent..]) {
                Ok(n) => sent += n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(e) => panic!("{e}"),
            }
        }
    })
}

#[tokio::test]
async fn a_pipe_served_by_the_same_user_answers() {
    let dir = TempDir::new().unwrap();
    let server = serve_one(&dir);
    let answer = LocalClient::for_data_dir(dir.path())
        .call("GET", "/health", None)
        .await
        .unwrap();
    assert_eq!(answer, serde_json::json!({}));
    server.await.unwrap();
}

#[tokio::test]
async fn with_no_pipe_the_agent_is_said_not_to_be_running() {
    let dir = TempDir::new().unwrap();
    let e = LocalClient::for_data_dir(dir.path())
        .call("GET", "/health", None)
        .await
        .unwrap_err();
    assert!(
        matches!(&e, AgentError::Local(m) if m == MSG_NO_SOCKET),
        "{e:?}"
    );
}
