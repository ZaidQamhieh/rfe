//! The host's app catalog: lists the apps the agent's computer offers and starts one by its opaque catalog id.
//! The id is checked against its pattern before it is used in a URL.

use crate::agent_client::{AgentClient, AgentError, CODE_CAPABILITY_DENIED};
use crate::applog;
use crate::files::{drop_dead_token, session};
use crate::local_transport::{agent_data_dir, require_this_pc, LocalClient};
use crate::secrets::Offloaded;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::Manager;

/// The apps other devices may see, run and stop, as set on this PC.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppsPolicy {
    pub restricted: bool,
    pub allowed: Vec<String>,
}

/// One entry of the PC's app catalog. It carries no path or command.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HostApp {
    pub id: String,
    pub name: String,
    /// Whether the host can start this entry; a launch is refused when false.
    pub launchable: bool,
    pub description: String,
    pub icon: String,
    pub category: String,
}

/// The catalog reply: the entries and whether this computer may launch them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HostAppCatalog {
    pub platform: String,
    /// Whether this computer may launch apps.
    pub launch_allowed: bool,
    pub apps: Vec<HostApp>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Started {
    status: String,
}

/// The shape of a catalog id: `app_` followed by 64 lowercase hex digits.
pub fn validate_app_id(id: &str) -> Result<(), AgentError> {
    let ok = id.len() == 68
        && id
            .strip_prefix("app_")
            .is_some_and(|h| h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    if ok {
        Ok(())
    } else {
        Err(AgentError::Local(format!("unexpected app id {id:?}")))
    }
}

impl AgentClient {
    /// Fetches the host's app catalog. Needs the ViewApps grant.
    pub async fn host_apps(&self, token: &str) -> Result<HostAppCatalog, AgentError> {
        self.call_json(reqwest::Method::GET, "/apps", token).await
    }

    /// Asks the agent to start one catalog entry (`POST /apps/{id}/launch`). A success means the
    /// host's launcher accepted the request, not that the app finished starting.
    pub async fn launch_host_app(&self, token: &str, id: &str) -> Result<(), AgentError> {
        validate_app_id(id)?;
        let started: Started = self
            .call_json(reqwest::Method::POST, &format!("/apps/{id}/launch"), token)
            .await?;
        if started.status == "started" {
            Ok(())
        } else {
            Err(AgentError::Local(format!(
                "the agent answered with an unknown launch status {:?}",
                started.status
            )))
        }
    }
}

/// The error codes of the app endpoints, each with its user-facing wording and next step.
pub const APP_MESSAGES: &[(&str, &str)] = &[
    (
        "APP_VIEW_FORBIDDEN",
        "This computer is not allowed to see the PC's apps. On the PC's agent, turn on app viewing for this computer, then refresh.",
    ),
    (
        "APP_LAUNCH_FORBIDDEN",
        "This computer may see the PC's apps but not start them. On the PC's agent, turn on app launching for this computer.",
    ),
    (
        CODE_CAPABILITY_DENIED,
        "This computer is not allowed to use the PC's apps. On the PC's agent, turn on app viewing and launching for this computer.",
    ),
    (
        "APP_NOT_FOUND",
        "That app is no longer in the PC's catalog. It may have been uninstalled. Refresh the list.",
    ),
    (
        "APP_NOT_LAUNCHABLE",
        "The PC has no way to start that app. It is listed but cannot be launched from here.",
    ),
    (
        "APP_NOT_ALLOWED",
        "The owner of this computer has not allowed that app to be used from other devices. Allow it under Allowed apps on the PC.",
    ),
    (
        "APP_LAUNCH_BUSY",
        "The PC is already starting another app. Wait a moment, then try again.",
    ),
    (
        "NO_INTERACTIVE_SESSION",
        "Nobody is signed in to a graphical desktop on the host, so there is nowhere to open the app. Sign in at the PC, then try again.",
    ),
    (
        "APP_LAUNCH_UNAVAILABLE",
        "The PC's app launcher is not available (on Linux it needs the gio tool). Install it on the PC, then try again.",
    ),
    (
        "APP_LAUNCH_FAILED",
        "The PC tried to start the app and could not. Check that it still works on the PC.",
    ),
    (
        "APP_CATALOG_RATE_LIMITED",
        "Too many requests for the app list. Wait a minute, then refresh.",
    ),
    (
        "APP_LAUNCH_RATE_LIMITED",
        "Too many app launches. The agent allows only a few per minute. Wait a minute, then try again.",
    ),
    (
        "APP_CATALOG_UNSUPPORTED",
        "The PC's operating system does not support the app catalog yet.",
    ),
    (
        "BAD_APP_ID",
        "The agent refused the app id as malformed. This is a bug in the app.",
    ),
];

/// The message shown when the agent has no `/apps` route.
pub const NO_CATALOG_MESSAGE: &str =
    "This agent has no app catalog. Update the agent on the PC, then try again.";

/// The user-facing message for an error from either app endpoint; other codes use the app's general wording.
pub fn describe(e: &AgentError) -> String {
    if let AgentError::Server { status, code, .. } = e {
        if let Some((_, text)) = APP_MESSAGES.iter().find(|(c, _)| c == code) {
            return (*text).to_string();
        }
        if *status == 404 && code == "HTTP_404" {
            return NO_CATALOG_MESSAGE.to_string();
        }
    }
    e.to_string()
}

pub async fn list(dir: &Path, store: &Offloaded) -> Result<HostAppCatalog, AgentError> {
    let (client, token) = session(dir, store).await?;
    let r = client.host_apps(&token).await;
    if let Err(e) = &r {
        drop_dead_token(dir, store, &token, e).await?;
    }
    match &r {
        Ok(c) => applog::debug(&format!("listed {} host apps", c.apps.len())),
        Err(e) => applog::error(&format!("listing host apps failed: {e}")),
    }
    r
}

/// Starts one catalog entry. The id is validated before anything is sent.
pub async fn launch(dir: &Path, store: &Offloaded, id: &str) -> Result<(), AgentError> {
    validate_app_id(id)?;
    let (client, token) = session(dir, store).await?;
    let r = client.launch_host_app(&token, id).await;
    if let Err(e) = &r {
        drop_dead_token(dir, store, &token, e).await?;
    }
    match &r {
        Ok(()) => applog::info(&format!("asked the host to start {id}")),
        Err(e) => applog::error(&format!("starting {id} failed: {e}")),
    }
    r
}

/// Reads the allowlist.
pub async fn policy(dir: &Path, store: &Offloaded) -> Result<AppsPolicy, AgentError> {
    let (client, token) = session(dir, store).await?;
    let r = client
        .call_device_json(reqwest::Method::GET, "/apps/policy", &token, None)
        .await;
    if let Err(e) = &r {
        drop_dead_token(dir, store, &token, e).await?;
    }
    serde_json::from_value(r?)
        .map_err(|e| AgentError::Local(format!("unexpected app allowlist answer: {e}")))
}

/// Saves the allowlist on the agent whose data folder is `agent_dir`, over its local socket. Every id is checked before anything is sent.
pub async fn set_policy(
    agent_dir: &Path,
    restricted: bool,
    allowed: &[String],
) -> Result<AppsPolicy, AgentError> {
    for id in allowed {
        validate_app_id(id)?;
    }
    let body = serde_json::json!({ "restricted": restricted, "allowed": allowed });
    let r = LocalClient::for_data_dir(agent_dir)
        .call_checked("PUT", "/apps/policy", Some(&body))
        .await;
    match &r {
        Err(e) => applog::error(&format!("saving the app allowlist failed: {e}")),
        Ok(_) => applog::info(&format!(
            "app allowlist saved: restricted={restricted}, {} allowed",
            allowed.len()
        )),
    }
    serde_json::from_value(r?)
        .map_err(|e| AgentError::Local(format!("unexpected app allowlist answer: {e}")))
}

// Each command takes no URL, path or command; a launch takes only a catalog id, which is validated before use.
// Errors are returned as the sentence to show.
fn app_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_host_apps(
    app: tauri::AppHandle,
    host: Option<String>,
) -> Result<HostAppCatalog, String> {
    let dir = app_dir(&app)?;
    list(&dir, &Offloaded::os_keystore().scoped(host))
        .await
        .map_err(|e| describe(&e))
}

#[tauri::command]
pub async fn get_apps_policy(
    app: tauri::AppHandle,
    host: Option<String>,
) -> Result<AppsPolicy, String> {
    let dir = app_dir(&app)?;
    policy(&dir, &Offloaded::os_keystore().scoped(host))
        .await
        .map_err(|e| describe(&e))
}

/// Saves the allowlist on this PC's agent; for any other `host` it is refused with a message to change it on that computer.
#[tauri::command]
pub async fn set_apps_policy(
    host: Option<String>,
    restricted: bool,
    allowed: Vec<String>,
) -> Result<AppsPolicy, String> {
    require_this_pc(host.as_deref())?;
    let dir = agent_data_dir().map_err(|e| e.to_string())?;
    set_policy(&dir, restricted, &allowed)
        .await
        .map_err(|e| describe(&e))
}

#[tauri::command]
pub async fn launch_host_app(
    app: tauri::AppHandle,
    host: Option<String>,
    id: String,
) -> Result<(), String> {
    let dir = app_dir(&app)?;
    launch(&dir, &Offloaded::os_keystore().scoped(host), &id)
        .await
        .map_err(|e| describe(&e))
}
