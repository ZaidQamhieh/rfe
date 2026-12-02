//! The plain decisions behind the Windows pipe connector (src/pipe_identity.rs): pipe name, SID text and the
//! same-user check. They hold no Windows calls, so they run on every platform. What the operating system reports
//! for a real pipe is checked in tests/local_transport_pipe.rs, which needs a Windows run.

use rfe_desktop_lib::pipe_identity::{
    pipe_name, same_user, sid_text, MSG_PIPE_OTHER_USER, PIPE_NAME_PREFIX,
};

/// The raw bytes of S-1-5-21-1-2-3-1001: revision 1, 5 sub-authorities, authority 5, then each as 4 bytes (LE).
fn sid_bytes(authority: [u8; 6], subs: &[u32]) -> Vec<u8> {
    let mut raw = vec![1, subs.len() as u8];
    raw.extend_from_slice(&authority);
    for s in subs {
        raw.extend_from_slice(&s.to_le_bytes());
    }
    raw
}

fn me() -> Vec<u8> {
    sid_bytes([0, 0, 0, 0, 0, 5], &[21, 1, 2, 3, 1001])
}

#[test]
fn sid_text_prints_the_windows_form() {
    assert_eq!(sid_text(&me()).as_deref(), Some("S-1-5-21-1-2-3-1001"));
    // Everyone: S-1-1-0.
    assert_eq!(
        sid_text(&sid_bytes([0, 0, 0, 0, 0, 1], &[0])).as_deref(),
        Some("S-1-1-0")
    );
    // An authority that does not fit 32 bits is written in hexadecimal.
    assert_eq!(
        sid_text(&sid_bytes([0, 1, 0, 0, 0, 5], &[7])).as_deref(),
        Some("S-1-0x000100000005-7")
    );
}

#[test]
fn sid_text_refuses_a_malformed_sid() {
    let mut cut = me();
    cut.truncate(cut.len() - 1);
    let mut other_revision = me();
    other_revision[0] = 2;
    let none = sid_bytes([0, 0, 0, 0, 0, 5], &[]);
    let too_many = sid_bytes([0, 0, 0, 0, 0, 5], &[1; 16]);
    for (what, raw) in [
        ("empty", vec![]),
        ("only a revision", vec![1]),
        ("cut short", cut),
        ("revision 2", other_revision),
        ("no sub-authority", none),
        ("16 sub-authorities", too_many),
    ] {
        assert_eq!(sid_text(&raw), None, "{what}");
    }
}

#[test]
fn only_the_same_sid_is_the_same_user() {
    assert!(same_user(&me(), &me()));
    let other = sid_bytes([0, 0, 0, 0, 0, 5], &[21, 1, 2, 3, 1002]);
    assert!(!same_user(&other, &me()), "another user");
    let prefix = sid_bytes([0, 0, 0, 0, 0, 5], &[21, 1, 2, 3]);
    assert!(!same_user(&prefix, &me()), "a SID that is a prefix of mine");
    assert!(!same_user(&[], &me()), "the server's SID is unreadable");
    assert!(!same_user(&me(), &[]), "my own SID is unreadable");
    assert!(!same_user(&[], &[]), "neither is readable");
    let mut padded = me();
    padded.extend_from_slice(&[0xAA, 0xBB]);
    assert!(
        same_user(&padded, &me()),
        "bytes after the SID do not matter"
    );
}

#[test]
fn a_bare_drive_names_the_pipe_the_agent_names() {
    // The agent cleans "C:" to "C:." (filepath.Clean) before hashing, so the digest covers "c:.".
    let want = r"\\.\pipe\rfe-local-S-1-5-21-1-2-3-1001-1cce1292ceccc3cc";
    assert_eq!(
        pipe_name("S-1-5-21-1-2-3-1001", "C:").as_deref(),
        Some(want)
    );
}

#[test]
fn pipe_name_matches_the_agents_name() {
    // The same literal is asserted in the agent: agent/internal/localapi/pipe_vector_test.go.
    let want = r"\\.\pipe\rfe-local-S-1-5-21-1-2-3-1001-dc098556a6c8a35f";
    for dir in [
        r"C:\Users\Alice\.rfe",
        "C:/Users/Alice/.rfe",
        r"c:\USERS\alice\.RFE",
        r"C:\Users\Alice\.rfe\",
        r"C:\Users\\Alice\.\.rfe",
        r"C:\Users\Bob\..\Alice\.rfe",
    ] {
        assert_eq!(
            pipe_name("S-1-5-21-1-2-3-1001", dir).as_deref(),
            Some(want),
            "{dir}"
        );
    }
    assert!(want.starts_with(PIPE_NAME_PREFIX));
}

#[test]
fn another_folder_or_user_is_another_pipe() {
    let a = pipe_name("S-1-5-21-1-2-3-1001", r"C:\Users\Alice\.rfe").unwrap();
    let b = pipe_name("S-1-5-21-1-2-3-1001", r"C:\Users\Alice\.rfe2").unwrap();
    let c = pipe_name("S-1-5-21-1-2-3-1002", r"C:\Users\Alice\.rfe").unwrap();
    assert!(a != b && a != c && b != c);
}

#[test]
fn pipe_name_refuses_text_that_is_not_a_sid() {
    for sid in [
        "",
        "S-1-5",
        "S-1-5-21-1-2-3-1001\\evil",
        "S-1-5-21--1",
        "x-1-5-21-1",
        "S-1-5-21-1-2-3-1001-",
        "S-1-0x5-21",
        "S-1-5-1-2-3-4-5-6-7-8-9-10-11-12-13-14-15-16",
    ] {
        assert_eq!(pipe_name(sid, r"C:\x"), None, "{sid:?}");
    }
}

#[test]
fn the_refusal_says_nothing_was_sent_and_what_to_do() {
    for want in ["different user", "sent nothing", "same user"] {
        assert!(MSG_PIPE_OTHER_USER.contains(want), "{want}");
    }
}
