//! The desktop's line to the agent on its own PC (src/local_transport.rs): the version gate, its time limit and
//! cache, the error answers, and a round trip against a real agent. The stand-in agent (support/fake_agent.rs)
//! plays the agents no real binary can: one without the `local-api` feature, one that never answers.

mod common;
#[path = "support/fake_agent.rs"]
mod fake_agent;

use common::{free_port, Agent};
use fake_agent::{health_with, FakeLocalAgent};
use rfe_desktop_lib::agent_client::AgentError;
use rfe_desktop_lib::local_transport::{
    is_this_pc, require_this_pc, LocalClient, LOCAL_API_FEATURE, MSG_AGENT_TOO_OLD,
    MSG_DESKTOP_TOO_OLD, MSG_NO_SOCKET, MSG_OTHER_COMPUTER, THIS_PC_HOST,
};
use rfe_desktop_lib::{apps, pair_inbox};
use std::path::Path;
use std::time::{Duration, Instant};
use tempfile::TempDir;

fn local_message(e: AgentError) -> String {
    match e {
        AgentError::Local(m) => m,
        other => panic!("not a local error: {other:?}"),
    }
}

#[tokio::test]
async fn an_agent_without_local_api_is_refused_and_the_agent_is_the_side_to_update() {
    let fake = FakeLocalAgent::start(|_| Some((200, health_with(&["files", "search"]))));
    let client = LocalClient::for_data_dir(fake.dir());

    let e = client.check_local_api().await.unwrap_err();
    assert_eq!(local_message(e), MSG_AGENT_TOO_OLD);
    assert!(MSG_AGENT_TOO_OLD.contains("Update the agent"));

    // Any operation is refused the same way and nothing but /health reaches the agent.
    let body = serde_json::json!({ "ttlSeconds": 600 });
    let e = client
        .call_checked("POST", "/pairing/generate", Some(&body))
        .await
        .unwrap_err();
    assert_eq!(local_message(e), MSG_AGENT_TOO_OLD);
    let seen = fake.seen();
    assert!(
        seen.iter().all(|l| l.starts_with("GET /v1/health ")),
        "{seen:?}"
    );
}

#[tokio::test]
async fn an_agent_that_turns_the_desktop_away_makes_the_desktop_the_side_to_update() {
    let fake = FakeLocalAgent::start(|_| {
        Some((
            426,
            r#"{"code":"CLIENT_TOO_OLD","message":"upgrade the client"}"#.to_string(),
        ))
    });
    let e = LocalClient::for_data_dir(fake.dir())
        .check_local_api()
        .await
        .unwrap_err();
    assert_eq!(local_message(e), MSG_DESKTOP_TOO_OLD);
    assert!(MSG_DESKTOP_TOO_OLD.contains("Update the desktop app"));
}

#[tokio::test]
async fn an_agent_with_local_api_passes_and_the_pass_is_remembered() {
    let fake = FakeLocalAgent::start(|_| Some((200, health_with(&[LOCAL_API_FEATURE]))));
    let client = LocalClient::for_data_dir(fake.dir());
    client.check_local_api().await.unwrap();
    client.check_local_api().await.unwrap();
    let health_reads = fake
        .seen()
        .iter()
        .filter(|l| l.contains("/v1/health"))
        .count();
    assert_eq!(health_reads, 1, "{:?}", fake.seen());
}

#[tokio::test]
async fn a_silent_agent_costs_the_gate_one_second_not_the_request_limit() {
    let fake = FakeLocalAgent::start(|_| None);
    let t = Instant::now();
    let e = LocalClient::for_data_dir(fake.dir())
        .check_local_api()
        .await
        .unwrap_err();
    let took = t.elapsed();
    assert!(took < Duration::from_secs(5), "waited {took:?}");
    assert!(
        local_message(e).contains("did not answer within 1 s"),
        "the limit is named"
    );
}

#[tokio::test]
async fn with_no_socket_the_agent_is_said_not_to_be_running() {
    let nothing = TempDir::new().unwrap();
    let client = LocalClient::for_data_dir(nothing.path());
    assert!(!client.socket_exists());
    let e = client
        .call_checked("GET", "/pair/requests", None)
        .await
        .unwrap_err();
    assert_eq!(local_message(e), MSG_NO_SOCKET);
}

#[tokio::test]
async fn a_real_agent_offers_local_api_and_its_errors_come_back_as_the_agents_own() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    let client = LocalClient::for_data_dir(Path::new(a.dir()));
    client
        .check_local_api()
        .await
        .expect("a current agent has local-api");

    let health = client.call("GET", "/health", None).await.unwrap();
    assert_eq!(health["status"], "ok", "{health}");
    assert!(
        health["features"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f == LOCAL_API_FEATURE),
        "{health}"
    );

    // An answered request that was not a success: the agent's code and status, not a transport error.
    let e = client
        .call_checked("POST", "/pair/requests/deadbeefdeadbeef/approve", None)
        .await
        .unwrap_err();
    assert!(
        matches!(&e, AgentError::Server { status: 404, code, .. } if code == "NOT_FOUND"),
        "{e:?}"
    );
}

#[tokio::test]
async fn a_socket_file_with_no_agent_behind_it_is_not_running_not_unreachable() {
    // A stopped agent can leave its socket file behind: the file exists, but nothing listens (ECONNREFUSED).
    let dir = TempDir::new().unwrap();
    std::fs::create_dir_all(dir.path().join("local")).unwrap();
    drop(
        std::os::unix::net::UnixListener::bind(dir.path().join("local").join("api.sock")).unwrap(),
    );
    let client = LocalClient::for_data_dir(dir.path());
    assert!(client.socket_exists(), "the stale file is there");

    let e = client.call("GET", "/health", None).await.unwrap_err();
    assert_eq!(local_message(e), MSG_NO_SOCKET);
}

#[tokio::test]
async fn an_agent_that_never_answers_gets_the_timeout_and_its_connection_is_closed() {
    let fake = FakeLocalAgent::start(|_| None);
    let e = LocalClient::for_data_dir(fake.dir())
        .check_local_api()
        .await
        .unwrap_err();
    assert!(local_message(e).contains("did not answer within 1 s"));

    // Whatever drove the connection must not outlive the call: the agent sees the close soon after.
    let t = Instant::now();
    while fake.closed_unanswered() == 0 && t.elapsed() < Duration::from_secs(2) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        fake.closed_unanswered(),
        1,
        "the connection was still open {:?} after the timeout",
        t.elapsed()
    );
}
#[test]
fn only_no_host_or_the_this_pc_sentinel_means_this_pc() {
    for this in [None, Some(""), Some("  "), Some(THIS_PC_HOST)] {
        assert!(is_this_pc(this), "{this:?}");
        assert!(require_this_pc(this).is_ok(), "{this:?}");
    }
    for other in [
        "192.168.1.9:8765",
        "nas.example:8765",
        "This-PC",
        "this-pc2",
    ] {
        assert!(!is_this_pc(Some(other)), "{other}");
        assert_eq!(
            require_this_pc(Some(other)).unwrap_err(),
            MSG_OTHER_COMPUTER
        );
    }
    assert!(MSG_OTHER_COMPUTER.contains("on that computer"));
}

#[tokio::test]
async fn the_owner_only_commands_do_not_act_on_this_pc_for_another_computer() {
    // Nothing is running here, so a command that did reach this PC's agent would fail with another message
    // (or, with an agent, would change it). For a saved computer each one refuses with the same sentence.
    let other = || Some("192.168.1.9:8765".to_string());

    let e = pair_inbox::list_pair_requests(other()).await.unwrap_err();
    assert_eq!(e, MSG_OTHER_COMPUTER);

    let e = pair_inbox::answer_pair_request(other(), "abc123".into(), true, None)
        .await
        .unwrap_err();
    assert_eq!(e, MSG_OTHER_COMPUTER);

    let e = apps::set_apps_policy(other(), true, Vec::new())
        .await
        .unwrap_err();
    assert_eq!(e, MSG_OTHER_COMPUTER);
}
