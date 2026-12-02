//! Reads and switches the two account options ("Add a central server" and "Host a central server") over this computer's local socket.

use crate::agent_client::AgentError;
use crate::local_transport::LocalClient;
use serde::Serialize;
use serde_json::Value;

/// The two options as the agent reports them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub add_central: bool,
    pub host_central: bool,
}

/// Reads the options out of a `GET /settings` body. A missing row is off.
pub fn from_settings(body: &Value) -> Options {
    Options {
        add_central: body
            .get("addCentral")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        host_central: body
            .get("hostCentral")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

/// The wire key of an option the window may switch, or `None` for any other name.
pub fn wire_key(name: &str) -> Option<&'static str> {
    match name {
        "addCentral" => Some("addCentral"),
        "hostCentral" => Some("hostCentral"),
        _ => None,
    }
}

/// Reads both options from this computer's agent.
pub async fn read() -> Result<Options, AgentError> {
    let local = LocalClient::this_pc()?;
    let body = local.call_checked("GET", "/settings", None).await?;
    Ok(from_settings(&body))
}

/// Switches one option on or off, then returns both as the agent now has them.
pub async fn switch(name: &str, on: bool) -> Result<Options, AgentError> {
    let key =
        wire_key(name).ok_or_else(|| AgentError::Local("that is not an account option".into()))?;
    let mut body = serde_json::Map::new();
    body.insert(key.to_string(), Value::Bool(on));
    let local = LocalClient::this_pc()?;
    local
        .call_checked("PATCH", "/settings", Some(&Value::Object(body)))
        .await?;
    read().await
}

pub mod commands {
    use super::{read, switch, Options};

    /// Returns both account options of this computer.
    #[tauri::command]
    pub async fn account_options() -> Result<Options, String> {
        read().await.map_err(|e| e.to_string())
    }

    /// Switches one account option ("addCentral" or "hostCentral") on or off.
    #[tauri::command]
    pub async fn account_option_set(name: String, on: bool) -> Result<Options, String> {
        switch(&name, on).await.map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_missing_row_is_off() {
        assert_eq!(
            from_settings(&json!({})),
            Options {
                add_central: false,
                host_central: false
            }
        );
    }

    #[test]
    fn both_rows_are_read_as_sent() {
        let o = from_settings(&json!({"addCentral": true, "hostCentral": false}));
        assert_eq!(
            o,
            Options {
                add_central: true,
                host_central: false
            }
        );
    }

    #[test]
    fn only_the_two_options_can_be_switched() {
        assert_eq!(wire_key("addCentral"), Some("addCentral"));
        assert_eq!(wire_key("hostCentral"), Some("hostCentral"));
        assert_eq!(wire_key("appsRestricted"), None);
        assert_eq!(wire_key(""), None);
    }
}
