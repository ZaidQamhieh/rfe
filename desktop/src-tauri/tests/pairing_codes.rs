//! Generating a pairing code for a phone from the app, over the agent's local socket (SR-7: only the local
//! owner may, and needs no login): the owner gets a usable one-time code, an agent that refuses gets the
//! "not allowed" state, closing the pairing dialog ends the live QR, and a code never reaches `state.json`
//! or a `{:?}`. Run against a throwaway agent. The log is checked in its own test binary
//! (`pairing_codes_log.rs`), because the log is process-wide.

mod common;

#[path = "support/fake_agent.rs"]
mod fake_agent;
#[path = "support/ui.rs"]
mod ui;
use common::{free_port, Agent};
use fake_agent::{health_with, FakeLocalAgent};
use rfe_desktop_lib::agent_client::{capture_fingerprint, AgentError};
use rfe_desktop_lib::flows;
use rfe_desktop_lib::local_transport::{LOCAL_API_FEATURE, MSG_NO_SOCKET};
use rfe_desktop_lib::pairing_codes::{self, TTL_SECONDS};
use rfe_desktop_lib::secrets::{MemoryStore, Offloaded};
use std::path::Path;
use tempfile::TempDir;

const PW: &str = "pw-for-pairing-codes-test";
/// What the agent's pairing code now is: the QR secret, 128 random bits in hex (FR-17), not 8 letters.
const CODE_LEN: usize = 32;
/// The longest a QR secret lives on the agent, whatever the window asks for.
const AGENT_MAX_SECONDS: u64 = 300;

/// The folder the owner's window finds the local socket in.
fn agent_dir(a: &Agent) -> &Path {
    Path::new(a.dir())
}

/// An app data folder holding a saved login, so there is a `state.json` to look for a code in.
async fn admin(a: &Agent, fp: &str, dir: &Path, store: &Offloaded) -> flows::Saved {
    flows::login(dir, &a.host, fp, "owner", PW, "Admin", store)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_account_session_gets_a_code_that_pairs_a_device_exactly_once() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());

    let made = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    assert_eq!(made.status, "ok", "{made:?}");
    assert_eq!(made.code.len(), CODE_LEN, "{made:?}");
    assert!(made.code.chars().all(|c| c.is_ascii_hexdigit()), "{made:?}");
    assert_eq!(made.expires_in_seconds, TTL_SECONDS.min(AGENT_MAX_SECONDS));

    // The code is a real one: a phone (here, another app data folder) pairs with it, once.
    let phone = TempDir::new().unwrap();
    let paired = flows::pair(phone.path(), &a.host, &fp, &made.code, "Phone", &store)
        .await
        .expect("the generated code pairs a device");
    assert!(!paired.token.is_empty());
    assert!(a.devices_cli().contains("Phone"));
    let again = flows::pair(phone.path(), &a.host, &fp, &made.code, "Phone 2", &store)
        .await
        .unwrap_err();
    assert!(
        matches!(&again, AgentError::Server { code, .. } if code == "INVALID_CODE"),
        "{again:?}"
    );
}

#[tokio::test]
async fn generating_again_makes_a_different_code_and_the_agent_accepts_it() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());

    let first = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    let second = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    assert_ne!(first.code, second.code);
    flows::pair(
        TempDir::new().unwrap().path(),
        &a.host,
        &fp,
        &second.code,
        "Phone",
        &store,
    )
    .await
    .expect("the newest code works");
}

#[tokio::test]
async fn a_device_paired_with_a_code_does_not_limit_the_owner_and_keeps_its_own_login() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());
    let dir = TempDir::new().unwrap();
    let ordinary = flows::pair(dir.path(), &a.host, &fp, &a.pair_code(), "Desktop", &store)
        .await
        .unwrap();

    // The window asks the agent as its local owner, so that device's grants do not matter.
    let made = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    assert_eq!(made.status, "ok", "{made:?}");

    // Nothing about the device's own login changed.
    let saved = flows::load_saved(dir.path(), &store).unwrap();
    assert_eq!(saved.token, ordinary.token);
    assert_eq!(
        flows::list_devices(dir.path(), &store).await.unwrap().len(),
        1
    );
}

#[tokio::test]
async fn with_no_agent_running_nothing_is_sent_and_the_error_says_so() {
    let nobody = TempDir::new().unwrap();
    let err = pairing_codes::generate(nobody.path()).await.unwrap_err();
    assert!(
        matches!(&err, AgentError::Local(m) if m == MSG_NO_SOCKET),
        "{err:?}"
    );
}

#[tokio::test]
async fn an_agent_that_refuses_gets_the_not_allowed_state_not_an_error() {
    let fake = FakeLocalAgent::start(|line| {
        if line.starts_with("GET /v1/health ") {
            Some((200, health_with(&[LOCAL_API_FEATURE])))
        } else {
            Some((403, r#"{"code":"FORBIDDEN","message":"no"}"#.to_string()))
        }
    });
    let made = pairing_codes::generate(fake.dir()).await.unwrap();
    assert_eq!(made.status, "forbidden", "{made:?}");
    assert!(
        made.code.is_empty() && made.expires_in_seconds == 0,
        "{made:?}"
    );
}

/// Closing the pairing dialog ends the live QR on the agent (`DELETE /pairing/qr`, FR-17): the code it showed
/// stops pairing a device, while a code made afterwards still does.
#[tokio::test]
async fn closing_the_dialog_ends_the_live_qr_so_its_code_no_longer_pairs() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());

    let shown = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    assert_eq!(shown.status, "ok", "{shown:?}");
    pairing_codes::close_qr(agent_dir(&a)).await.unwrap();
    let phone = TempDir::new().unwrap();
    let late = flows::pair(phone.path(), &a.host, &fp, &shown.code, "Phone", &store)
        .await
        .unwrap_err();
    assert!(
        matches!(&late, AgentError::Server { code, .. } if code == "INVALID_CODE"),
        "{late:?}"
    );

    // Control: closing is about that dialog's QR, not about pairing as such.
    let next = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    flows::pair(phone.path(), &a.host, &fp, &next.code, "Phone", &store)
        .await
        .expect("a code made after the close pairs");
}

/// What the close sends: a `DELETE` of `/v1/pairing/qr`, after the feature check, and nothing else.
#[tokio::test]
async fn the_dialog_close_sends_delete_pairing_qr_and_nothing_else() {
    let fake = FakeLocalAgent::start(|line| {
        if line.starts_with("GET /v1/health ") {
            Some((200, health_with(&[LOCAL_API_FEATURE])))
        } else {
            Some((204, String::new()))
        }
    });
    pairing_codes::close_qr(fake.dir()).await.unwrap();
    assert_eq!(
        fake.seen(),
        ["GET /v1/health HTTP/1.1", "DELETE /v1/pairing/qr HTTP/1.1"]
    );
}

#[tokio::test]
async fn a_code_is_in_no_file_and_no_debug_output() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());
    let dir = TempDir::new().unwrap();
    admin(&a, &fp, dir.path(), &store).await;

    let made = pairing_codes::generate(agent_dir(&a)).await.unwrap();
    assert_eq!(made.status, "ok");

    let debug = format!("{made:?}");
    assert!(!debug.contains(&made.code), "{debug}");

    // Nothing in the app's data folder holds it (state.json is the only file the app writes there;
    // look at every file anyway).
    let mut seen = 0;
    for entry in std::fs::read_dir(dir.path()).unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() {
            seen += 1;
            let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).into_owned();
            assert!(
                !text.contains(&made.code),
                "{} holds the code",
                path.display()
            );
        }
    }
    assert!(seen > 0, "state.json should exist");
    assert!(dir.path().join("state.json").is_file());
}

/// Every message the window can show for this feature is in the guide, and still in the app.
#[test]
fn every_message_of_this_feature_is_explained_and_still_in_the_app() {
    const STEMS: &[&str] = &[
        "This login cannot create pairing codes",
        "This pairing code has expired",
        "unexpected response: the agent sent no pairing code",
    ];
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let guide = std::fs::read_to_string(root.join("../docs/user-guide.md")).unwrap();
    let mut code = String::new();
    code.push_str(&ui::js());
    for f in ["../ui/index.html", "src/pairing_codes.rs"] {
        code.push_str(&std::fs::read_to_string(root.join(f)).unwrap());
    }
    let flat = code.split_whitespace().collect::<Vec<_>>().join(" ");
    for stem in STEMS {
        assert!(
            guide.contains(stem),
            "user-guide.md does not explain {stem:?}"
        );
        assert!(
            code.contains(stem) || flat.contains(stem),
            "{stem:?} is listed but no longer in the app"
        );
    }
}

#[tokio::test]
async fn the_lifetime_from_the_settings_is_what_the_agent_gives_the_code() {
    let a = Agent::start(free_port());
    if a.skip_without_local_socket() {
        return;
    }
    a.add_user("owner", PW);

    for (asked, got) in [
        (120, 120),
        (300, 300),
        (600, AGENT_MAX_SECONDS),
        (7, AGENT_MAX_SECONDS),
        (86_400, AGENT_MAX_SECONDS),
    ] {
        let made = pairing_codes::generate_for(agent_dir(&a), asked)
            .await
            .unwrap();
        assert_eq!(made.status, "ok", "{made:?}");
        assert_eq!(made.expires_in_seconds, got, "asked for {asked}");
    }
}
