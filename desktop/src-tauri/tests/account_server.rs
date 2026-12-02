//! The account-server controls of the desktop app core: the fingerprint is worked out from the key,
//! the plain-words errors, and a trust request whose confirmed fingerprint is wrong is refused before
//! any session is opened. Against a throwaway agent (set RFE_AGENT_BIN to a built one): pinning a
//! server needs the account password, turning the role on or off and unpinning do not.

mod common;

use common::{free_port, Agent};
use rfe_desktop_lib::account_server::{self, clean_name, key_fingerprint, ChangeTarget};
use rfe_desktop_lib::agent_client::{capture_fingerprint, AgentError};
use rfe_desktop_lib::flows;
use rfe_desktop_lib::secrets::{MemoryStore, Offloaded};
use tempfile::TempDir;

/// 32 zero bytes, standard base64.
const ZERO_KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
/// SHA-256 of 32 zero bytes.
const ZERO_FP: &str = "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925";

#[test]
fn the_fingerprint_is_the_sha256_of_the_raw_key() {
    assert_eq!(key_fingerprint(ZERO_KEY).unwrap(), ZERO_FP);
    assert_eq!(key_fingerprint(&format!(" {ZERO_KEY}\n")).unwrap(), ZERO_FP);
}

#[test]
fn something_that_is_not_a_32_byte_key_is_refused() {
    for bad in ["", "not base64!", "Zm9v", "AAAA"] {
        let e = key_fingerprint(bad).unwrap_err();
        assert!(
            e.to_string().contains(account_server::NOT_A_KEY),
            "{bad:?}: {e}"
        );
    }
}

#[test]
fn a_name_from_another_computer_is_made_safe_to_show() {
    assert_eq!(clean_name("  Office PC ", "x"), "Office PC");
    assert_eq!(clean_name("", "fallback"), "fallback");
    assert_eq!(clean_name("bad\u{7}name", "fallback"), "fallback");
    assert_eq!(clean_name(&"a".repeat(65), "fallback"), "fallback");
    assert_eq!(clean_name(&"a".repeat(64), "fallback").len(), 64);
}

fn server(status: u16, code: &str) -> AgentError {
    AgentError::Server {
        status,
        code: code.into(),
        message: "m".into(),
    }
}

#[test]
fn refusals_are_said_in_plain_words() {
    assert_eq!(
        account_server::explain(&server(403, "FORBIDDEN")),
        account_server::NOT_ALLOWED
    );
    assert_eq!(
        account_server::explain(&server(403, "ACCOUNT_SERVER_DISABLED")),
        account_server::DISABLED
    );
    assert_eq!(
        account_server::explain(&server(403, "CAPABILITY_DENIED")),
        account_server::PASSWORD_NEEDED
    );
    assert_eq!(
        account_server::explain(&server(401, "INVALID_CREDENTIALS")),
        account_server::WRONG_PASSWORD
    );
    assert_eq!(
        account_server::explain(&server(429, "RATE_LIMITED")),
        account_server::TOO_MANY_PASSWORDS
    );
    assert_eq!(
        account_server::explain(&server(404, "HTTP_404")),
        account_server::TOO_OLD
    );
    assert_eq!(
        account_server::explain(&server(400, "BAD_REQUEST")),
        "The agent refused that change: m"
    );
}

#[tokio::test]
async fn trusting_a_key_with_another_fingerprint_sends_nothing() {
    let dir = std::env::temp_dir().join("rfe-account-server-test-never-created");
    let store = Offloaded::new(MemoryStore::default());
    let wrong = "0f".repeat(32);
    let e = account_server::trust(
        &dir,
        &store,
        &ChangeTarget {
            host: None,
            agent_dir: &dir,
        },
        "Office PC",
        ZERO_KEY,
        &wrong,
        "pw",
    )
    .await
    .unwrap_err();
    assert!(e.to_string().contains(account_server::KEY_CHANGED), "{e}");
    assert!(!dir.exists(), "no session or file was touched");
}

const OWNER_PASSWORD: &str = "pw-for-account-server-test";

/// A change aimed at this computer: the throwaway agent's own data folder stands for it.
fn here(a: &Agent) -> ChangeTarget<'_> {
    ChangeTarget {
        host: None,
        agent_dir: std::path::Path::new(a.dir()),
    }
}

/// A throwaway agent with one account, and a desktop login to it as that account.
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
} // S1 (rfe-6rgz.12): the agent takes a change to the account-server role or the trusted server only over
  // the local socket, and its local owner needs no account password. This replaces
  // `trusting_a_server_needs_the_account_password_and_with_it_succeeds`, which expected PASSWORD_NEEDED and
  // WRONG_PASSWORD from the old HTTPS rule. Another computer is refused before any request: see
  // `a_change_aimed_at_another_computer_is_refused_before_any_request` in account_server_local.rs.
#[tokio::test]
async fn this_computer_trusts_a_server_through_the_local_socket_without_a_password() {
    if !common::modern("account server controls") {
        return;
    }
    let Some((a, store, dir)) = signed_in().await else {
        return;
    };

    let before = account_server::status(dir.path(), &store).await.unwrap();
    assert!(before.settings.trusted_server.is_none());

    let after = account_server::trust(
        dir.path(),
        &store,
        &here(&a),
        "Office PC",
        ZERO_KEY,
        ZERO_FP,
        "",
    )
    .await
    .unwrap();
    let pinned = after.settings.trusted_server.expect("the key is pinned");
    assert_eq!(pinned.key_fingerprint, ZERO_FP);
    assert_eq!(pinned.name, "Office PC");
}

#[tokio::test]
async fn turning_the_role_on_and_unpinning_need_no_password() {
    if !common::modern("account server controls") {
        return;
    }
    let Some((a, store, dir)) = signed_in().await else {
        return;
    };
    let on = account_server::set_enabled(dir.path(), &store, &here(&a), true)
        .await
        .unwrap();
    assert!(on.settings.enabled);
    account_server::trust(
        dir.path(),
        &store,
        &here(&a),
        "Office PC",
        ZERO_KEY,
        ZERO_FP,
        OWNER_PASSWORD,
    )
    .await
    .unwrap();
    let off = account_server::untrust(dir.path(), &store, &here(&a))
        .await
        .unwrap();
    assert!(off.settings.trusted_server.is_none());
}
// S1 (rfe-6rgz.12): this replaces `too_many_wrong_passwords_are_refused_in_words_even_for_the_right_one`.
// A change for this computer goes over the local socket, which checks no account password, so there is no
// failed-password budget to spend: wrong passwords are ignored and never end in a 429.
#[tokio::test]
async fn a_change_for_this_computer_checks_no_password_so_it_is_never_rate_limited() {
    if !common::modern("account server controls") {
        return;
    }
    let Some((a, store, dir)) = signed_in().await else {
        return;
    };
    for _ in 0..40 {
        let status = account_server::trust(
            dir.path(),
            &store,
            &here(&a),
            "Office PC",
            ZERO_KEY,
            ZERO_FP,
            "wrong",
        )
        .await
        .unwrap();
        assert_eq!(
            status
                .settings
                .trusted_server
                .expect("pinned")
                .key_fingerprint,
            ZERO_FP
        );
    }
}
