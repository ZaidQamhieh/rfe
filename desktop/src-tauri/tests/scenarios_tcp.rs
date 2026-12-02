//! The protocol/scenarios files without "local": true, run from the desktop's Rust code over TCP (pinned HTTPS):
//! health through the app's pre-pairing probe, pair requests through the app's pairing flow, and calls as the
//! owner's admin device with its bearer token. One fresh agent per scenario. Set RFE_AGENT_BIN to a built agent.
mod common;

use common::{free_port, identity, Agent, Raw};
use rfe_desktop_lib::agent_client::{capture_fingerprint, AgentError};
use rfe_desktop_lib::flows;
use rfe_desktop_lib::secrets::{MemoryStore, Offloaded};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const PW: &str = "pw-for-tcp-scenarios";

/// The TCP scenario ids this runner must run, sorted. A file added to protocol/scenarios without a line here fails.
const EXPECTED: &[&str] = &[
    "apps-policy-loopback-refused",
    "c1-delete-missing",
    "c1-delete-missing-trash",
    "fr12-floor-revoke-exempt",
    "fr13-accounts-off",
    "fr13-update-not-routed",
    "fr14-backups-remote-refused",
    "fr16-remote-clear-refused",
    "fr18-one-pending-per-source",
    "health-open",
    "pair-approve-remote-refused",
    "pair-lock-after-five-wrong-codes",
    "s1-closed-refuses",
    "s1-open-accepts",
    "transfer-other-device-404",
];

fn scenarios_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../protocol/scenarios")
}

/// The setup list of a scenario: "file:<name>", "floor:<n>" (FR-12) and "accounts:off" (SR-16).
struct Setup {
    files: Vec<String>,
    floor: Option<u32>,
    accounts_off: bool,
}

fn setup_of(sc: &Value) -> Setup {
    let mut s = Setup {
        files: Vec::new(),
        floor: None,
        accounts_off: false,
    };
    for item in sc["setup"].as_array().into_iter().flatten() {
        let item = item.as_str().unwrap();
        if let Some(name) = item.strip_prefix("file:") {
            s.files.push(name.to_string());
        } else if let Some(n) = item.strip_prefix("floor:") {
            s.floor = Some(n.parse().unwrap());
        } else if item == "accounts:off" {
            s.accounts_off = true;
        } else {
            panic!("unknown setup {item:?}");
        }
    }
    s
}

/// The owner's admin session: the bearer token and the device id of the login.
async fn admin_session(a: &Agent) -> (String, String) {
    a.add_user("owner", PW);
    let fp = capture_fingerprint(&a.host).await.unwrap();
    let store = Offloaded::new(MemoryStore::default());
    let dir = TempDir::new().unwrap();
    flows::login(dir.path(), &a.host, &fp, "owner", PW, "Admin", &store)
        .await
        .unwrap();
    let saved = flows::load_saved(dir.path(), &store).unwrap();
    (saved.token, saved.device_id)
}

/// One login per agent: a second /login within 2 s is refused (FR-20), so the session is kept for the scenario.
async fn admin_creds(a: &Agent, cache: &mut Option<(String, String)>) -> (String, String) {
    if cache.is_none() {
        *cache = Some(admin_session(a).await);
    }
    cache.clone().unwrap()
}

#[tokio::test]
async fn tcp_scenarios_run_through_the_rust_client() {
    let mut files: Vec<PathBuf> = std::fs::read_dir(scenarios_dir())
        .expect("protocol/scenarios")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    let mut ran = Vec::new();
    for file in files {
        let sc: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap())
            .unwrap_or_else(|e| panic!("{file:?}: {e}"));
        let steps = sc["steps"].as_array().unwrap();
        if steps.iter().any(|s| s["local"] == true) {
            continue;
        }
        let id = sc["id"].as_str().unwrap().to_string();
        let setup = setup_of(&sc);
        let a = Agent::start_for_scenario(free_port(), setup.floor, setup.accounts_off);
        if a.skip_without_local_socket() {
            return;
        }
        let roots = a.roots().to_path_buf();
        for name in &setup.files {
            std::fs::write(roots.join(name), b"x").unwrap();
        }
        let mut admin = None;
        for (i, st) in steps.iter().enumerate() {
            run_step(&a, &roots, &id, i, st, &mut admin).await;
        }
        ran.push(id);
    }
    ran.sort();
    assert_eq!(ran, EXPECTED, "the TCP scenarios that ran");
}

async fn run_step(
    a: &Agent,
    roots: &Path,
    id: &str,
    i: usize,
    st: &Value,
    admin: &mut Option<(String, String)>,
) {
    let want = st["expect"]["status"].as_u64().unwrap() as u16;
    let want_code = st["expect"]["code"].as_str().unwrap_or("");
    let root = roots.to_str().unwrap();
    match st["do"].as_str().unwrap() {
        "health" => {
            // No token: the app's probe before pairing reads /health with none.
            let dir = TempDir::new().unwrap();
            flows::probe(dir.path(), &a.host)
                .await
                .unwrap_or_else(|e| panic!("{id} step {i}: health (want {want}): {e:?}"));
            // The probe does not show the status or the body, so the same answer is read again here.
            let (code, body) = Raw::new(&a.host).call("GET", "/health", None, None).await;
            assert_eq!(code, want, "{id} step {i}: health = {code} {body}");
            let names_local = body["features"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|f| f.as_str() == Some("local-api"));
            assert!(
                !names_local,
                "{id} step {i}: the TCP answer names local-api: {body}"
            );
        }
        "pair_request" => {
            if st["dialog"] == "open" {
                let (code, body) = a.local("POST", "/pairing/generate", None);
                assert_eq!(code, 200, "{id} step {i}: open the dialog: {body}");
            }
            let dir = TempDir::new().unwrap();
            let store = Offloaded::new(MemoryStore::default());
            let fp = capture_fingerprint(&a.host).await.unwrap();
            match flows::request_pairing(dir.path(), &a.host, &fp, "tablet", &store).await {
                Ok(_) if want == 200 => {}
                Err(AgentError::Server { status, code, .. })
                    if status == want && code == want_code => {}
                other => panic!("{id} step {i}: pair request: {other:?}, want {want} {want_code}"),
            }
        }
        "call" => {
            let method = st["method"].as_str().unwrap();
            let as_admin = st["as"] == "admin";
            let raw_path = st["path"].as_str().unwrap();
            let (token, admin_id) = if as_admin || raw_path.contains("{admin_id}") {
                admin_creds(a, admin).await
            } else {
                (String::new(), String::new())
            };
            let path = raw_path.replace("{admin_id}", &admin_id);
            let bearer = as_admin.then_some(token.as_str());
            let (code, body) = Raw::new(&a.host)
                .call(method, &path, bearer, st.get("body").cloned())
                .await;
            assert_eq!(code, want, "{id} step {i}: {method} {path} = {code} {body}");
            if !want_code.is_empty() {
                assert_eq!(
                    body["code"].as_str().unwrap_or(""),
                    want_code,
                    "{id} step {i}: {body}"
                );
            }
        }
        "delete" => {
            let paths: Vec<String> = st["paths"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.as_str().unwrap().replace("{root}", root))
                .collect();
            let q = if st["permanent"] == true {
                "/fs?permanent=true"
            } else {
                "/fs"
            };
            let (token, _) = admin_creds(a, admin).await;
            let (code, body) = Raw::new(&a.host)
                .delete_as(&token, q, json!({ "paths": paths }))
                .await;
            assert_eq!(code, want, "{id} step {i}: delete = {code} {body}");
            let want_items = st["expect"]["results"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let got = body["results"].as_array().cloned().unwrap_or_default();
            assert_eq!(got.len(), want_items.len(), "{id} step {i}: {body}");
            for (j, (g, w)) in got.iter().zip(&want_items).enumerate() {
                let path = w["path"].as_str().unwrap().replace("{root}", root);
                assert_eq!(
                    g["path"].as_str(),
                    Some(path.as_str()),
                    "{id} step {i} item {j}: path"
                );
                assert_eq!(
                    g["ok"].as_bool(),
                    w["ok"].as_bool(),
                    "{id} step {i} item {j}: ok"
                );
                assert_eq!(
                    g["error"]["code"].as_str().unwrap_or(""),
                    w["code"].as_str().unwrap_or(""),
                    "{id} step {i} item {j}: code"
                );
            }
        }
        "transfer_cross_device" => {
            // The owner opens a session. A second device, paired and approved at the PC, asks for it: a session belongs
            // to the device that opened it, so the answer is 404 NOT_FOUND, as for an unknown id.
            use sha2::{Digest, Sha256};
            let (token, _admin_id) = admin_creds(a, admin).await;
            let data = b"another device's upload".to_vec();
            let body = json!({
                "path": roots.join("own.bin").to_str().unwrap(),
                "size": data.len(),
                "sha256": hex::encode(Sha256::digest(&data)),
                "chunkSize": 1000,
                "overwrite": false,
            });
            let (code, opened) = Raw::new(&a.host)
                .call("POST", "/transfers", Some(token.as_str()), Some(body))
                .await;
            assert_eq!(code, 201, "{id} step {i}: open the session: {opened}");
            let sid = opened["id"].as_str().unwrap().to_string();
            // The second device: the dialog is open, its request waits, and the owner approves it at the PC.
            let (c, body) = a.local("POST", "/pairing/generate", None);
            assert_eq!(c, 200, "{id} step {i}: open the dialog: {body}");
            let dir2 = TempDir::new().unwrap();
            let store2 = Offloaded::new(MemoryStore::default());
            let fp = capture_fingerprint(&a.host).await.unwrap();
            let wait = flows::request_pairing(dir2.path(), &a.host, &fp, "tablet", &store2)
                .await
                .unwrap_or_else(|e| panic!("{id} step {i}: request pairing: {e:?}"));
            let (c, body) = a.local(
                "POST",
                &format!("/pair/requests/{}/approve", wait.request_id),
                None,
            );
            assert!(
                (200..300).contains(&c),
                "{id} step {i}: approve = {c} {body}"
            );
            let other = match flows::poll_pairing(dir2.path(), &wait, &store2).await {
                Ok(flows::PairProgress::Approved(s)) => s.token,
                other => panic!("{id} step {i}: poll = {other:?}"),
            };
            let (code, body) = Raw::new(&a.host)
                .call(
                    "GET",
                    &format!("/transfers/{sid}"),
                    Some(other.as_str()),
                    None,
                )
                .await;
            assert_eq!(
                code, want,
                "{id} step {i}: GET as the other device = {code} {body}"
            );
            assert_eq!(
                body["code"].as_str().unwrap_or(""),
                want_code,
                "{id} step {i}: {body}"
            );
        }
        "pair_wrong_code" => {
            // One identity with a valid device proof on every try; only the code is wrong. Same source, so the lock counts them (FR-16).
            let (dev, _keep) = identity();
            let fp = a.status_fingerprint();
            let raw = Raw::new(&a.host);
            for _ in 0..st["repeat"].as_u64().unwrap_or(1) {
                let n = raw.nonce().await;
                let body = json!({
                    "pairingCode": st["code"].as_str().unwrap(), "deviceLabel": "T",
                    "deviceId": dev.device_id(), "devicePublicKey": dev.public_key_b64(),
                    "nonce": n, "signature": dev.proof_b64(&fp, &n),
                });
                match raw.refused("/pair", body).await {
                    AgentError::Server { status, code, .. }
                        if status == want && code == want_code => {}
                    other => {
                        panic!("{id} step {i}: wrong code: {other:?}, want {want} {want_code}")
                    }
                }
            }
        }
        other => panic!("{id} step {i}: unknown op {other}"),
    }
}
