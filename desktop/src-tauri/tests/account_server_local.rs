//! Changes to the account-server role and the trusted server go over this computer's local socket only:
//! the agent refuses them over HTTPS for every caller. A change aimed at another computer is refused before
//! any session is opened or request sent; one aimed at this computer reaches the local socket (a stand-in
//! agent records what arrives) and not the HTTPS route of the real agent that holds the signed-in session.
//! The signed-in tests need RFE_AGENT_BIN set to a built agent.

mod common;
#[path = "support/fake_agent.rs"]
mod fake_agent;

use common::{free_port, Agent};
use fake_agent::{health_with, FakeLocalAgent};
use rfe_desktop_lib::account_server::{self, ChangeTarget, REMOTE_CHANGE_REFUSED};
use rfe_desktop_lib::agent_client::{capture_fingerprint, AgentError};
use rfe_desktop_lib::flows;
use rfe_desktop_lib::local_transport::{LOCAL_API_FEATURE, THIS_PC_HOST};
use rfe_desktop_lib::secrets::{MemoryStore, Offloaded};
use std::path::Path;
use tempfile::TempDir;

/// 32 zero bytes, standard base64, and its SHA-256.
const ZERO_KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const ZERO_FP: &str = "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925";
const OWNER_PASSWORD: &str = "pw-for-account-server-local-test";

const HEALTH_LINE: &str = "GET /v1/health HTTP/1.1";
const PUT_LINE: &str = "PUT /v1/settings/account-server HTTP/1.1";
const DELETE_LINE: &str = "DELETE /v1/settings/account-server HTTP/1.1";

/// A stand-in local socket that offers `local-api` and answers every change with `answer`.
fn fake_local(answer: (u16, &'static str)) -> FakeLocalAgent {
    FakeLocalAgent::start(move |line| {
        if line.starts_with("GET /v1/health ") {
            Some((200, health_with(&[LOCAL_API_FEATURE])))
        } else {
            Some((answer.0, answer.1.to_string()))
        }
    })
}

#[tokio::test]
async fn a_change_aimed_at_another_computer_is_refused_before_any_request() {
    let fake = fake_local((200, "{}"));
    // Nothing is signed in and the app folder does not exist: a request or a session would fail differently.
    let app_dir = std::env::temp_dir().join("rfe-account-server-local-never-created");
    let store = Offloaded::new(MemoryStore::default());
    let target = ChangeTarget {
        host: Some("saved-host-id"),
        agent_dir: fake.dir(),
    };

    let e = account_server::set_enabled(&app_dir, &store, &target, true)
        .await
        .unwrap_err();
    assert!(
        matches!(&e, AgentError::Local(m) if m == REMOTE_CHANGE_REFUSED),
        "{e:?}"
    );
    let e = account_server::trust(
        &app_dir,
        &store,
        &target,
        "Office PC",
        ZERO_KEY,
        ZERO_FP,
        OWNER_PASSWORD,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(&e, AgentError::Local(m) if m == REMOTE_CHANGE_REFUSED),
        "{e:?}"
    );
    let e = account_server::untrust(&app_dir, &store, &target)
        .await
        .unwrap_err();
    assert_eq!(account_server::explain(&e), REMOTE_CHANGE_REFUSED);

    assert!(
        fake.seen().is_empty(),
        "a request was sent: {:?}",
        fake.seen()
    );
    assert!(!app_dir.exists(), "no session or file was touched");
}

/// A throwaway agent with one account and a desktop login to it: the HTTPS session a change reads back with.
async fn signed_in() -> Option<(Agent, Offloaded, TempDir)> {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return None;
    }
    a.add_user("owner", OWNER_PASSWORD);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());
    let dir = TempDir::new().unwrap();
    flows::login(
        dir.path(),
        &a.host,
        &fp,
        "owner",
        OWNER_PASSWORD,
        "Admin PC",
        &store,
    )
    .await
    .unwrap();
    Some((a, store, dir))
}

#[tokio::test]
async fn a_change_for_this_computer_goes_to_its_local_socket_not_to_https() {
    if !common::modern("account server changes over the local socket") {
        return;
    }
    let Some((a, store, dir)) = signed_in().await else {
        return;
    };
    let fake = fake_local((200, "{}"));
    for host in [None, Some(""), Some(THIS_PC_HOST)] {
        let target = ChangeTarget {
            host,
            agent_dir: fake.dir(),
        };
        account_server::set_enabled(dir.path(), &store, &target, true)
            .await
            .unwrap();
        account_server::trust(
            dir.path(),
            &store,
            &target,
            "Office PC",
            ZERO_KEY,
            ZERO_FP,
            OWNER_PASSWORD,
        )
        .await
        .unwrap();
        account_server::untrust(dir.path(), &store, &target)
            .await
            .unwrap();
    }
    // The gate answer is remembered, so each change after the first is one request.
    let mut want = vec![HEALTH_LINE];
    for _ in 0..3 {
        want.extend([PUT_LINE, PUT_LINE, DELETE_LINE]);
    }
    assert_eq!(fake.seen(), want);

    // The real agent, reached over HTTPS only for the read-back, saw no change.
    let after = account_server::status(dir.path(), &store).await.unwrap();
    assert!(
        !after.settings.enabled && after.settings.trusted_server.is_none(),
        "{after:?}"
    );
    let _ = a;
}

#[tokio::test]
async fn the_agents_refusal_keeps_its_plain_words() {
    if !common::modern("account server changes over the local socket") {
        return;
    }
    let Some((_a, store, dir)) = signed_in().await else {
        return;
    };
    let fake = fake_local((403, r#"{"code":"FORBIDDEN","message":"no"}"#));
    let target = ChangeTarget {
        host: None,
        agent_dir: Path::new(fake.dir()),
    };
    let e = account_server::set_enabled(dir.path(), &store, &target, true)
        .await
        .unwrap_err();
    assert_eq!(
        account_server::explain(&e),
        account_server::NOT_ALLOWED,
        "{e:?}"
    );
}
