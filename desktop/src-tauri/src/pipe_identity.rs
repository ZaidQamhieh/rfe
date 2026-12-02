//! The plain decisions behind the Windows named-pipe connector (src/local_transport.rs): what the agent's pipe is
//! called, what a SID looks like as text, and whether the process serving the pipe is the same user as this app.
//! They hold no Windows calls, so they build and are tested on every platform; the connector reads the real values
//! from the operating system. The pipe name must match the agent's `localapi.PipeName` (agent/internal/localapi/
//! pipe_policy.go) byte for byte, as the agent creates the pipe under that name and never another.

use sha2::{Digest, Sha256};

/// Starts every pipe name the agent serves; the user's SID and a digest of the data folder follow.
pub const PIPE_NAME_PREFIX: &str = r"\\.\pipe\rfe-local-";

/// Shown when the process serving the pipe is not this user's, or cannot be identified. Nothing was sent to it.
pub const MSG_PIPE_OTHER_USER: &str = "The RFE agent's local pipe on this PC is served by a different user, or by a process that could not be identified, so this app sent nothing to it. Stop that process, or start the agent as the same user that runs this app.";

/// The most sub-authorities a SID can carry (SID_MAX_SUB_AUTHORITIES).
const MAX_SUB_AUTHORITIES: usize = 15;

/// The number of bytes the SID at the start of `raw` occupies (revision, count, 6-byte authority, 4 bytes per
/// sub-authority), or None when `raw` is not a well-formed SID (revision other than 1, no sub-authority, too many,
/// or cut short).
fn sid_len(raw: &[u8]) -> Option<usize> {
    let (&revision, rest) = raw.split_first()?;
    let &count = rest.first()?;
    let count = usize::from(count);
    let len = 8 + 4 * count;
    (revision == 1 && (1..=MAX_SUB_AUTHORITIES).contains(&count) && raw.len() >= len).then_some(len)
}

/// The SID at the start of `raw` as text, such as `S-1-5-21-1-2-3-1001`, or None when it is malformed. The authority
/// is decimal when it fits 32 bits and hexadecimal (`0x...`) otherwise, like the Windows API prints it.
pub fn sid_text(raw: &[u8]) -> Option<String> {
    let len = sid_len(raw)?;
    let authority = raw[2..8]
        .iter()
        .fold(0u64, |acc, b| acc << 8 | u64::from(*b));
    let mut text = if authority >> 32 == 0 {
        format!("S-1-{authority}")
    } else {
        format!("S-1-0x{authority:012x}")
    };
    for sub in raw[8..len].chunks_exact(4) {
        text.push('-');
        text.push_str(&u32::from_le_bytes([sub[0], sub[1], sub[2], sub[3]]).to_string());
    }
    Some(text)
}

/// Whether `server` and `own` are the same SID. Anything malformed on either side is not the same (fail closed);
/// bytes after the SID itself are ignored.
pub fn same_user(server: &[u8], own: &[u8]) -> bool {
    match (sid_len(server), sid_len(own)) {
        (Some(a), Some(b)) => server[..a] == own[..b],
        _ => false,
    }
}

/// Whether `s` is the text form of a SID the agent would put in a pipe name: `S-1-`, a decimal authority, then 1 to
/// 15 decimal sub-authorities (the agent's own rule, which keeps odd text out of the name).
fn valid_sid_text(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("S-1-") else {
        return false;
    };
    let parts: Vec<&str> = rest.split('-').collect();
    (2..=MAX_SUB_AUTHORITIES + 1).contains(&parts.len())
        && parts
            .iter()
            .all(|p| (1..=10).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

/// `dir` the way Windows path cleaning writes it, so that two spellings of one folder give one pipe name: slashes
/// become backslashes, repeated separators, `.` and the part before a `..` vanish, and the case is folded. A drive
/// letter (`C:`) or a leading `\\` (network path) is kept as it is.
fn normalize_dir(dir: &str) -> String {
    let path = dir.replace('/', "\\");
    let (prefix, rest) = match path.as_bytes() {
        [_, b':', ..] => path.split_at(2),
        [b'\\', b'\\', ..] => path.split_at(2),
        _ => ("", path.as_str()),
    };
    let rooted = rest.starts_with('\\');
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if rooted => {}
            p => parts.push(p),
        }
    }
    let mut out = String::from(prefix);
    if rooted {
        out.push('\\');
    }
    out.push_str(&parts.join("\\"));
    // A bare drive (`C:`) gets the `.` that Go's filepath.Clean adds, so both sides derive one pipe name.
    if parts.is_empty() && !rooted {
        out.push('.');
    }
    out.to_lowercase()
}

/// The pipe the agent of data folder `dir` serves for the user with SID text `user_sid`: the prefix, the SID, and
/// the first 8 bytes (16 hex digits) of the SHA-256 of the cleaned folder. None when `user_sid` is not a SID.
pub fn pipe_name(user_sid: &str, dir: &str) -> Option<String> {
    if !valid_sid_text(user_sid) {
        return None;
    }
    let digest = Sha256::digest(normalize_dir(dir).as_bytes());
    Some(format!(
        "{PIPE_NAME_PREFIX}{user_sid}-{}",
        hex::encode(&digest[..8])
    ))
}
