//! A stand-in for the agent's local socket, for tests that need an answer no real agent gives (an agent without
//! the `local-api` feature, one that never answers, one that refuses). It listens on `<dir>/local/api.sock`
//! like the real daemon, reads each request, records its request line and answers as the handler says.
#![allow(dead_code)]

use std::io::{Read, Write};
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use tempfile::TempDir;

pub struct FakeLocalAgent {
    dir: TempDir,
    seen: Arc<Mutex<Vec<String>>>,
    closed: Arc<AtomicUsize>,
}

/// The `/health` answer of an agent that lists these features.
pub fn health_with(features: &[&str]) -> String {
    serde_json::json!({ "status": "ok", "name": "fake", "features": features }).to_string()
}

impl FakeLocalAgent {
    /// Starts it. `handler` gets the request line (`GET /v1/health HTTP/1.1`) and returns the status and JSON
    /// body to answer with, or `None` to keep the connection open and never answer (the number of such
    /// connections the client has since closed is `closed_unanswered`).
    pub fn start(handler: impl Fn(&str) -> Option<(u16, String)> + Send + 'static) -> Self {
        let dir = TempDir::new().unwrap();
        std::fs::create_dir_all(dir.path().join("local")).unwrap();
        let listener = UnixListener::bind(dir.path().join("local").join("api.sock")).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let closed = Arc::new(AtomicUsize::new(0));
        let closed_count = closed.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut raw = Vec::new();
                let mut buf = [0u8; 1024];
                while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => raw.extend_from_slice(&buf[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&raw).to_string();
                let line = head.lines().next().unwrap_or_default().to_string();
                log.lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(line.clone());
                match handler(&line) {
                    Some((status, body)) => {
                        let reply = format!(
                            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(reply.as_bytes());
                    }
                    None => {
                        // Keep the connection open without answering; note when the client closes it.
                        let closed = closed_count.clone();
                        std::thread::spawn(move || {
                            let mut buf = [0u8; 256];
                            while matches!(stream.read(&mut buf), Ok(n) if n > 0) {}
                            closed.fetch_add(1, Ordering::SeqCst);
                        });
                    }
                }
            }
        });
        Self { dir, seen, closed }
    }

    /// The agent's data folder, as a client names it.
    pub fn dir(&self) -> &Path {
        self.dir.path()
    }

    /// How many connections that were never answered the client has closed so far.
    pub fn closed_unanswered(&self) -> usize {
        self.closed.load(Ordering::SeqCst)
    }

    /// The request lines received so far.
    pub fn seen(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}
