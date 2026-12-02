//! The pairing-request inbox against a throwaway agent, over its local socket (SR-7: the agent serves the
//! list and the answers only to its local owner, who needs no login): what the owner sees and can do, the
//! limit of three, requests that are already gone, and an agent that is not running.
//! Requests are made the way a phone or another computer makes them (`flows::request_pairing`).

mod common;

#[path = "support/ui.rs"]
mod ui;
use common::{free_port, Agent};
use rfe_desktop_lib::agent_client::{capture_fingerprint, AgentError};
use rfe_desktop_lib::flows::{self, PairProgress, PairWait};
use rfe_desktop_lib::local_transport::MSG_NO_SOCKET;
use rfe_desktop_lib::pair_inbox::{self, Answer, LIMIT, TTL_SECONDS};
use rfe_desktop_lib::secrets::{MemoryStore, Offloaded};
use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};
use tempfile::TempDir;

const PW: &str = "pw-for-the-inbox-tests";

struct Setup {
    a: Agent,
    fp: String,
    store: Offloaded,
    /// The next source address (127.0.0.<n>) a computer asks from: the agent keeps one live request per source.
    next_source: AtomicU8,
}

async fn setup() -> Option<Setup> {
    let a = Agent::start_for_many_sources(free_port());
    if !a.require_pair_request().await {
        return None;
    }
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());
    Some(Setup {
        a,
        fp,
        store,
        next_source: AtomicU8::new(1),
    })
}

/// The agent's data folder: where the owner's window finds the local socket.
fn agent_dir(s: &Setup) -> &Path {
    Path::new(s.a.dir())
}

/// A computer asking to be paired, which keeps what it needs to collect the answer.
struct Asker {
    dir: TempDir,
    wait: PairWait,
}

async fn ask(s: &Setup, label: &str) -> Result<Asker, AgentError> {
    // Each computer asks from its own source address, as separate computers do.
    let from = s.next_source.fetch_add(1, Ordering::SeqCst);
    ask_from(s, from, label).await
}

/// Like `ask`, from source address 127.0.0.<from>: the same `from` twice is the same computer asking twice.
async fn ask_from(s: &Setup, from: u8, label: &str) -> Result<Asker, AgentError> {
    s.a.open_pairing_dialog(); // S1: the owner's dialog is open while the computers ask
    let dir = TempDir::new().unwrap();
    let host = s.a.host_from(from);
    let wait = flows::request_pairing(dir.path(), &host, &s.fp, label, &s.store).await?;
    Ok(Asker { dir, wait })
}

async fn poll(s: &Setup, who: &Asker) -> PairProgress {
    flows::poll_pairing(who.dir.path(), &who.wait, &s.store)
        .await
        .unwrap()
}

async fn load(s: &Setup) -> pair_inbox::Inbox {
    pair_inbox::load(agent_dir(s)).await.unwrap()
}

fn server_code(e: &AgentError) -> (u16, &str) {
    match e {
        AgentError::Server { status, code, .. } => (*status, code),
        other => panic!("not a server error: {other:?}"),
    }
}

#[tokio::test]
async fn lists_waiting_requests_then_accepts_one_and_rejects_another() {
    let Some(s) = setup().await else { return };
    let empty = load(&s).await;
    assert!(!empty.forbidden && empty.requests.is_empty(), "{empty:?}");
    assert_eq!((empty.limit, empty.ttl_seconds), (LIMIT, TTL_SECONDS));

    let first = ask(&s, "Phone A").await.unwrap();
    let second = ask(&s, "Phone B").await.unwrap();

    let inbox = load(&s).await;
    assert!(!inbox.forbidden);
    assert_eq!(inbox.requests.len(), 2, "{inbox:?}");
    // Oldest first, each with the code the asking side computed for itself: the owner compares
    // the two, so they must be the same.
    let (a, b) = (&inbox.requests[0], &inbox.requests[1]);
    assert_eq!((a.label.as_str(), b.label.as_str()), ("Phone A", "Phone B"));
    assert_eq!(a.id, first.wait.request_id);
    assert_eq!(a.match_code, first.wait.match_code);
    assert_eq!(b.match_code, second.wait.match_code);
    assert_ne!(a.match_code, b.match_code);
    assert_eq!(a.address, "127.0.0.1");
    assert!(a.replaces.is_empty());
    assert!(
        (100..=120).contains(&a.expires_in_seconds)
            && a.age_seconds + a.expires_in_seconds == TTL_SECONDS,
        "{a:?}"
    );

    // Nobody has answered yet, so nothing has been granted.
    assert!(matches!(poll(&s, &first).await, PairProgress::Pending));

    // A code the device does not show approves nothing.
    pair_inbox::approve_code(agent_dir(&s), &a.id, &b.match_code)
        .await
        .unwrap_err();
    assert!(matches!(poll(&s, &first).await, PairProgress::Pending));

    assert_eq!(
        pair_inbox::approve_code(agent_dir(&s), &a.id, &a.match_code)
            .await
            .unwrap(),
        Answer::Done
    );
    assert_eq!(
        pair_inbox::answer(agent_dir(&s), &b.id, false)
            .await
            .unwrap(),
        Answer::Done
    );

    // The end state, from the agent's side and from each asker's side.
    assert!(load(&s).await.requests.is_empty());
    assert!(s
        .a
        .pair_requests_cli()
        .contains("No pairing requests waiting"));
    match poll(&s, &first).await {
        PairProgress::Approved(saved) => assert!(!saved.token.is_empty()),
        other => panic!("Phone A should be approved, got {other:?}"),
    }
    assert!(matches!(poll(&s, &second).await, PairProgress::Rejected));
    let devices = s.a.devices_cli();
    assert!(devices.contains("Phone A"), "{devices}");
    assert!(!devices.contains("Phone B"), "{devices}");
    // Rejecting stored nothing for B, approving stored a login for A only.
    assert!(flows::load_saved(second.dir.path(), &s.store)
        .unwrap()
        .token
        .is_empty());
    assert!(!flows::load_saved(first.dir.path(), &s.store)
        .unwrap()
        .token
        .is_empty());
}

#[tokio::test]
async fn an_answered_or_unknown_request_is_gone_not_an_error() {
    let Some(s) = setup().await else { return };
    let one = ask(&s, "Phone A").await.unwrap();
    let id = one.wait.request_id.clone();

    assert_eq!(
        pair_inbox::answer(agent_dir(&s), &id, false).await.unwrap(),
        Answer::Done
    );
    // The same request again, from a window that had not refreshed yet, and an id nobody made.
    for (approve, id) in [(true, id.as_str()), (false, id.as_str())] {
        assert_eq!(
            pair_inbox::answer(agent_dir(&s), id, approve)
                .await
                .unwrap(),
            Answer::Gone
        );
    }
    let unknown = "deadbeefdeadbeefdeadbeefdeadbeef";
    assert_eq!(
        pair_inbox::answer(agent_dir(&s), unknown, true)
            .await
            .unwrap(),
        Answer::Gone
    );
    // The answer given first stands: it was a rejection, and approving later did not undo it.
    assert!(matches!(poll(&s, &one).await, PairProgress::Rejected));
}

#[tokio::test]
async fn an_id_that_is_not_an_id_never_reaches_the_agent() {
    let Some(s) = setup().await else { return };
    let waiting = ask(&s, "Phone A").await.unwrap();
    for bad in [
        "",
        "../devices",
        "a/b",
        "a b",
        "abc?x=1",
        "ab\u{e9}",
        &"a".repeat(65),
    ] {
        let err = pair_inbox::answer(agent_dir(&s), bad, true)
            .await
            .unwrap_err();
        assert!(
            matches!(&err, AgentError::Local(m) if m.contains("unexpected request id")),
            "{bad:?}: {err:?}"
        );
    }
    // Control: nothing was answered by any of those.
    assert_eq!(load(&s).await.requests.len(), 1);
    assert!(matches!(poll(&s, &waiting).await, PairProgress::Pending));
}

#[tokio::test]
async fn the_owner_needs_no_login_and_a_device_paired_with_a_code_changes_nothing() {
    let Some(s) = setup().await else { return };
    let waiting = ask(&s, "Phone A").await.unwrap();
    let id = waiting.wait.request_id.clone();

    // An ordinary device, paired with a code. Over HTTPS it could not list or answer (SR-7); the owner's
    // window does not go that way, so it neither needs nor is limited by any saved login.
    let guest = TempDir::new().unwrap();
    flows::pair(
        guest.path(),
        &s.a.host,
        &s.fp,
        &s.a.pair_code(),
        "Guest",
        &s.store,
    )
    .await
    .unwrap();

    let inbox = load(&s).await;
    assert!(!inbox.forbidden, "{inbox:?}");
    assert_eq!(inbox.requests.len(), 1, "{inbox:?}");
    assert!(matches!(poll(&s, &waiting).await, PairProgress::Pending));
    assert_eq!(
        pair_inbox::answer(agent_dir(&s), &id, true).await.unwrap(),
        Answer::Done
    );
}

#[tokio::test]
async fn one_pending_request_per_source_others_wait() {
    // The agent's rule (FR-18): one pending request per source address, and at most 64 waiting in all.
    // Requests from different sources all wait; they do not compete for three slots.
    let Some(s) = setup().await else { return };
    let mut askers = Vec::new();
    for (from, label) in [(1u8, "One"), (2, "Two"), (3, "Three")] {
        askers.push(
            ask_from(&s, from, label)
                .await
                .expect("a first request from a source"),
        );
    }

    // The same source asking again, while its first request is still waiting, is turned away.
    let err = ask_from(&s, 1, "One again")
        .await
        .err()
        .expect("a second pending request from one source is refused");
    assert_eq!(server_code(&err), (429, "PAIR_BUSY"), "{err:?}");

    // The other sources' requests all wait, and the refused one is not among them.
    let inbox = load(&s).await;
    let labels: Vec<_> = inbox.requests.iter().map(|r| r.label.as_str()).collect();
    assert_eq!(labels, ["One", "Two", "Three"], "{inbox:?}");

    // Answering one request does not disturb the others, and a new source is accepted.
    pair_inbox::answer(agent_dir(&s), &inbox.requests[0].id, false)
        .await
        .unwrap();
    ask_from(&s, 4, "Four")
        .await
        .expect("a new source is accepted after an answer");
    let labels: Vec<_> = load(&s)
        .await
        .requests
        .into_iter()
        .map(|r| r.label)
        .collect();
    assert_eq!(labels, ["Two", "Three", "Four"]);
}

#[tokio::test]
async fn with_no_agent_running_the_inbox_says_so_and_a_bad_id_is_still_refused_first() {
    // A data folder with no local socket: the agent is stopped (or too old to have one).
    let nobody = TempDir::new().unwrap();
    let err = pair_inbox::load(nobody.path()).await.unwrap_err();
    assert!(
        matches!(&err, AgentError::Local(m) if m == MSG_NO_SOCKET),
        "{err:?}"
    );
    let err = pair_inbox::answer(nobody.path(), "abc", true)
        .await
        .unwrap_err();
    assert!(matches!(&err, AgentError::Local(m) if m == MSG_NO_SOCKET));
    let err = pair_inbox::answer(nobody.path(), "a/b", true)
        .await
        .unwrap_err();
    assert!(matches!(&err, AgentError::Local(m) if m.contains("unexpected request id")));
}

/// Every message of the inbox is explained in the user guide, and is really in the app.
#[test]
fn every_inbox_message_is_in_the_user_guide_and_in_the_app() {
    const STEMS: &[&str] = &[
        "This agent is too old to list pairing requests",
        "This login cannot answer pairing requests.",
        "Type the 8-digit code that device shows",
        "The agent holds at most 3 waiting requests.",
        "That request already expired or was answered on the PC.",
        "Accepted ",
        "Refused ",
    ];
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let guide = std::fs::read_to_string(root.join("../docs/user-guide.md")).unwrap();
    let mut code = std::fs::read_to_string(root.join("src/pair_inbox.rs")).unwrap();
    code.push_str(&ui::js());
    code.push_str(&std::fs::read_to_string(root.join("../ui/index.html")).unwrap());
    let flat: String = code.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat = flat.replace("\\ ", "").replace("\" \"", "");
    for stem in STEMS {
        assert!(
            guide.contains(stem),
            "user-guide.md does not explain {stem:?}"
        );
        assert!(
            flat.contains(stem) || code.contains(stem),
            "{stem:?} is listed but no longer in the app"
        );
    }
}
