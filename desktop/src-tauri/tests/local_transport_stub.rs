//! On a platform with neither Unix sockets nor Windows named pipes a local call says so
//! straight away, with the stub's own message, instead of "not running" because no socket file can exist.
//! This file holds no test on Unix; it is compiled and run only on a target with neither.
#![cfg(not(any(unix, windows)))]

use rfe_desktop_lib::agent_client::AgentError;
use rfe_desktop_lib::local_transport::{LocalClient, MSG_PIPE_NOT_BUILT};
use tempfile::TempDir;

#[tokio::test]
async fn the_pipe_stub_is_reported_before_any_socket_check() {
    let nothing = TempDir::new().unwrap();
    let e = LocalClient::for_data_dir(nothing.path())
        .call("GET", "/health", None)
        .await
        .unwrap_err();
    assert!(
        matches!(&e, AgentError::Local(m) if m == MSG_PIPE_NOT_BUILT),
        "{e:?}"
    );
}
