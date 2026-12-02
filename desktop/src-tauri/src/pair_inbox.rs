//! The pairing-request inbox: lists the requests the agent holds and approves or rejects one.
//! Every call goes over the agent's local socket; a 403 from the agent is reported as `forbidden`.
//! A request id is checked before it is used.

use crate::agent_client::{
    valid_pair_request_id, AgentError, WaitingPairRequest, STATUS_FORBIDDEN,
};
use crate::applog;
use crate::flows::MIN_AGENT_FOR_APPROVAL;
use crate::local_transport::{agent_data_dir, require_this_pc, LocalClient};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// How long the agent keeps a request waiting.
pub const TTL_SECONDS: u64 = 120;
/// How many requests the agent holds at once; a further one is refused with `PAIR_BUSY`.
pub const LIMIT: usize = 3;

/// One waiting request to show. `label` and `address` come from the requester, so they are shown as plain text only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRequest {
    pub id: String,
    pub label: String,
    /// The pairing code the agent derives for this request.
    pub match_code: String,
    /// The address the request came from, as the agent saw it.
    pub address: String,
    /// Label of the paired device an approval would take over; empty for a new computer.
    pub replaces: String,
    pub age_seconds: u64,
    pub expires_in_seconds: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    /// Set when the login is not an account session; the agent then refuses to list or answer requests.
    pub forbidden: bool,
    pub requests: Vec<InboxRequest>,
    pub limit: usize,
    pub ttl_seconds: u64,
}

/// The outcome of an answer. `Gone` is not a failure: the request expired or was already answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Answer {
    Done,
    Gone,
}

fn digits(s: &str, from: usize, to: usize) -> Option<i64> {
    let part = s.get(from..to)?;
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    part.parse().ok()
}

/// Parses `YYYY-MM-DDTHH:MM:SSZ` into seconds since 1970.
fn parse_utc(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'Z'
    {
        return None;
    }
    let (y, m, d) = (digits(s, 0, 4)?, digits(s, 5, 7)?, digits(s, 8, 10)?);
    let (hh, mm, ss) = (digits(s, 11, 13)?, digits(s, 14, 16)?, digits(s, 17, 19)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 {
        return None;
    }
    // Days from 1970-01-01 (the proleptic Gregorian calendar, March-based years).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + hh * 3_600 + mm * 60 + ss)
}

/// The age of a listed request at `now` (unix seconds), derived from its expiry. An unreadable expiry is treated as a brand-new request, never as expired.
pub fn describe(r: &WaitingPairRequest, now: i64) -> InboxRequest {
    let left = parse_utc(&r.expires_at)
        .map(|exp| (exp - now).clamp(0, TTL_SECONDS as i64) as u64)
        .unwrap_or(TTL_SECONDS);
    InboxRequest {
        id: r.id.clone(),
        label: r.label.clone(),
        match_code: r.match_code.clone(),
        address: r.remote_ip.clone(),
        replaces: r.replaces.clone(),
        age_seconds: TTL_SECONDS - left,
        expires_in_seconds: left,
    }
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn inbox_of(list: &[WaitingPairRequest], now: i64) -> Inbox {
    Inbox {
        forbidden: false,
        requests: list.iter().map(|r| describe(r, now)).collect(),
        limit: LIMIT,
        ttl_seconds: TTL_SECONDS,
    }
}

/// Whether a response is the bare-text 404 that an agent without these routes sends.
fn too_old(e: AgentError) -> AgentError {
    match e {
        AgentError::Server {
            status: 404, code, ..
        } if code.starts_with("HTTP_") => AgentError::Local(format!(
            "This agent is too old to list pairing requests (it needs {MIN_AGENT_FOR_APPROVAL} or newer)."
        )),
        other => other,
    }
}
/// The list the agent sends: `{"requests": [...]}`.
#[derive(Default, Deserialize)]
#[serde(default)]
struct WaitingPairRequests {
    requests: Vec<WaitingPairRequest>,
}

/// Lists the requests waiting at the agent whose data folder is `agent_dir`, over its local socket. A 403 gives `forbidden: true` and no requests.
pub async fn load(agent_dir: &Path) -> Result<Inbox, AgentError> {
    let r = load_inner(agent_dir).await;
    match &r {
        Ok(i) if i.forbidden => applog::info("pairing requests: the agent refused to list them"),
        Ok(i) => applog::debug(&format!("{} pairing requests waiting", i.requests.len())),
        Err(e) => applog::error(&format!("listing pairing requests failed: {e}")),
    }
    r
}

async fn load_inner(agent_dir: &Path) -> Result<Inbox, AgentError> {
    let listed = LocalClient::for_data_dir(agent_dir)
        .call_checked("GET", "/pair/requests", None)
        .await
        .and_then(|v| {
            serde_json::from_value::<WaitingPairRequests>(v)
                .map_err(|e| AgentError::Local(format!("unexpected response: {e}")))
        });
    match listed {
        Ok(list) => Ok(inbox_of(&list.requests, now_unix())),
        Err(AgentError::Server {
            status: STATUS_FORBIDDEN,
            ..
        }) => Ok(Inbox {
            forbidden: true,
            requests: Vec::new(),
            limit: LIMIT,
            ttl_seconds: TTL_SECONDS,
        }),
        Err(e) => Err(too_old(e)),
    }
}

/// Approves (`approve`) or rejects one waiting request; an approved device starts browse-only.
pub async fn answer(
    agent_dir: &Path,
    request_id: &str,
    approve: bool,
) -> Result<Answer, AgentError> {
    let what = if approve { "approving" } else { "rejecting" };
    let r = answer_inner(agent_dir, request_id, approve).await;
    match &r {
        Ok(Answer::Done) => applog::info(&format!("{what} pairing request {request_id}: ok")),
        Ok(Answer::Gone) => applog::info(&format!(
            "{what} pairing request {request_id}: it was already gone"
        )),
        Err(e) => applog::error(&format!("{what} pairing request {request_id} failed: {e}")),
    }
    r
}

async fn answer_inner(
    agent_dir: &Path,
    request_id: &str,
    approve: bool,
) -> Result<Answer, AgentError> {
    if !valid_pair_request_id(request_id) {
        return Err(AgentError::Local(format!(
            "unexpected request id {request_id:?}"
        )));
    }
    let verb = if approve { "approve" } else { "reject" };
    match LocalClient::for_data_dir(agent_dir)
        .call_checked("POST", &format!("/pair/requests/{request_id}/{verb}"), None)
        .await
    {
        Ok(_) => Ok(Answer::Done),
        Err(AgentError::Server {
            status: 404, code, ..
        }) if code == "NOT_FOUND" => Ok(Answer::Gone),
        Err(e) => Err(too_old(e)),
    }
}

/// Approves the waiting request `request_id` with the code the owner typed from the asking device.
pub async fn approve_code(
    agent_dir: &Path,
    request_id: &str,
    code: &str,
) -> Result<Answer, AgentError> {
    let body = serde_json::json!({ "id": request_id, "code": code });
    let r = match LocalClient::for_data_dir(agent_dir)
        .call_checked("POST", "/pair/requests/approve-code", Some(&body))
        .await
    {
        Ok(_) => Ok(Answer::Done),
        Err(AgentError::Server {
            status: 404, code, ..
        }) if code == "NOT_FOUND" => Ok(Answer::Gone),
        Err(e) => Err(too_old(e)),
    };
    // The typed code is not logged.
    if let Err(e) = &r {
        applog::error(&format!(
            "approving pairing request {request_id} failed: {e}"
        ));
    }
    r
}

/// Lists the requests waiting at this PC's agent. For any other `host` it is an error with the message to look at that computer instead.
#[tauri::command]
pub async fn list_pair_requests(host: Option<String>) -> Result<Inbox, String> {
    require_this_pc(host.as_deref())?;
    load(&agent_data_dir().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn answer_pair_request(
    host: Option<String>,
    id: String,
    approve: bool,
    code: Option<String>,
) -> Result<Answer, String> {
    require_this_pc(host.as_deref())?;
    let dir = agent_data_dir().map_err(|e| e.to_string())?;
    let done = if approve {
        let code = code.ok_or("type the code the asking device shows")?;
        approve_code(&dir, &id, &code).await
    } else {
        answer(&dir, &id, false).await
    };
    done.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_computers_inbox_is_an_error_not_an_empty_list() {
        // The owner window shows this reason for a computer other than this PC, rather than "no requests".
        let err = tauri::async_runtime::block_on(list_pair_requests(Some(
            "192.168.1.9:8765".to_string(),
        )))
        .unwrap_err();
        assert_eq!(err, crate::local_transport::MSG_OTHER_COMPUTER);
    }

    fn waiting(expires_at: &str) -> WaitingPairRequest {
        WaitingPairRequest {
            id: "abc123".into(),
            label: "Pixel".into(),
            match_code: "1234 5678".into(),
            remote_ip: "192.168.1.5".into(),
            replaces: String::new(),
            expires_at: expires_at.into(),
        }
    }

    #[test]
    fn reads_the_agents_timestamps() {
        assert_eq!(parse_utc("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_utc("1970-01-02T00:00:01Z"), Some(86_401));
        // 2000-03-01 is after a leap day in a century year that is a leap year.
        assert_eq!(parse_utc("2000-03-01T00:00:00Z"), Some(951_868_800));
        assert_eq!(parse_utc("2026-10-04T12:34:56Z"), Some(1_791_117_296));
        for bad in [
            "",
            "2026-10-04 12:34:56Z",
            "2026-10-04T12:34:56+00:00",
            "2026-13-04T12:34:56Z",
            "2026-10-04T24:34:56Z",
            "+026-10-04T12:34:56Z",
            "2026-10-04T12:34:5éZ",
        ] {
            assert_eq!(parse_utc(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn age_and_time_left_add_up_to_the_lifetime() {
        let now = parse_utc("2026-10-04T12:00:00Z").unwrap();
        let r = describe(&waiting("2026-10-04T12:01:25Z"), now);
        assert_eq!((r.expires_in_seconds, r.age_seconds), (85, 35));
        assert_eq!(r.address, "192.168.1.5");
        assert_eq!(r.match_code, "1234 5678");
    }

    #[test]
    fn a_clock_that_disagrees_is_clamped_not_wrapped() {
        let now = parse_utc("2026-10-04T12:00:00Z").unwrap();
        // Already past its expiry on this clock, or further away than the lifetime allows.
        let past = describe(&waiting("2026-10-04T11:00:00Z"), now);
        assert_eq!((past.expires_in_seconds, past.age_seconds), (0, 120));
        let far = describe(&waiting("2026-10-04T13:00:00Z"), now);
        assert_eq!((far.expires_in_seconds, far.age_seconds), (120, 0));
        let unreadable = describe(&waiting("soon"), now);
        assert_eq!(unreadable.expires_in_seconds, 120);
    }
}
