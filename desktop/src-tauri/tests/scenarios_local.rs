//! The protocol/scenarios files marked "local": true, run against a real agent over its local socket: the owner's
//! path, no token (protocol/compat.md C1). Set RFE_AGENT_BIN to a built agent.
mod common;

use common::{free_port, Agent};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn scenarios_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../protocol/scenarios")
}

/// The local scenario ids this runner must run, sorted. A file added with a local step and no line here fails.
const EXPECTED: &[&str] = &[
    "c1-delete-missing-local",
    "fr14-backups-local-allowed",
    "fr16-local-clear-allowed",
    "health-local-socket",
];

#[test]
fn local_scenarios_run_over_the_socket() {
    let agent = Agent::start(free_port());
    if agent.skip_without_local_socket() {
        return;
    }
    let roots = agent.roots().to_path_buf();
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
        if !steps.iter().any(|s| s["local"] == true) {
            continue;
        }
        let id = sc["id"].as_str().unwrap().to_string();
        for f in sc["setup"].as_array().into_iter().flatten() {
            if let Some(name) = f.as_str().and_then(|s| s.strip_prefix("file:")) {
                std::fs::write(roots.join(name), b"x").unwrap();
            }
        }
        for (i, st) in steps.iter().enumerate() {
            run_step(&agent, &roots, &id, i, st);
        }
        ran.push(id);
    }
    ran.sort();
    assert_eq!(ran, EXPECTED, "the local scenarios that ran");
}

fn run_step(agent: &Agent, roots: &Path, id: &str, i: usize, st: &Value) {
    let want = st["expect"]["status"].as_u64().unwrap() as u16;
    let root = roots.to_str().unwrap();
    match st["do"].as_str().unwrap() {
        "health" => {
            let (code, body) = agent.local("GET", "/health", None);
            assert_eq!(code, want, "{id} step {i}: health = {code} {body}");
            let named = body["features"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|f| f.as_str() == Some("local-api"));
            assert!(
                named,
                "{id} step {i}: the local socket answer does not name local-api: {body}"
            );
        }
        "call" => {
            let method = st["method"].as_str().unwrap();
            let path = st["path"].as_str().unwrap();
            let (code, body) = agent.local(method, path, st.get("body").cloned());
            assert_eq!(code, want, "{id} step {i}: {method} {path} = {code} {body}");
            let want_code = st["expect"]["code"].as_str().unwrap_or("");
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
            let (code, body) = agent.local("DELETE", q, Some(json!({ "paths": paths })));
            assert_eq!(code, want, "{id} step {i}: delete = {code} {body}");
            let want_items = st["expect"]["results"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if want_items.is_empty() {
                return;
            }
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
                let got_code = g["error"]["code"].as_str().unwrap_or("");
                let want_code = w["code"].as_str().unwrap_or("");
                assert_eq!(got_code, want_code, "{id} step {i} item {j}: code");
            }
        }
        other => panic!("{id} step {i}: unknown op {other}"),
    }
}
