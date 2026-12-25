use crate::win32::{self, ActiveWindow};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DEFAULT_IGNORE_APPS: &[&str] = &[
    "1password.exe",
    "keepass.exe",
    "keepassxc.exe",
    "bitwarden.exe",
    "lockapp.exe",
];

const DEFAULT_SOURCE: &str = "windows-observer";
const DEFAULT_MAX_BUFFER: usize = 100;

#[derive(Serialize)]
struct NewEvent {
    #[serde(rename = "type")]
    event_type: &'static str,
    source: String,
    ts: u64,
    data: Value,
}

pub struct ObserverConfig {
    pub server_url: String,
    pub token: Option<String>,
    pub idle_threshold_sec: u64,
    pub ignore_apps: Vec<String>,
}

pub struct WindowObserver {
    endpoint: String,
    auth_header: Option<String>,
    source: String,
    idle_threshold_sec: u64,
    ignore_apps: HashSet<String>,
    max_buffer: usize,
    agent: ureq::Agent,
    last_window: Option<ActiveWindow>,
    is_idle: bool,
    last_idle_sec: u64,
    offline: bool,
    buffer: VecDeque<NewEvent>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl WindowObserver {
    pub fn new(config: ObserverConfig) -> Self {
        let mut ignore_apps: HashSet<String> = DEFAULT_IGNORE_APPS
            .iter()
            .map(|s| s.to_lowercase())
            .collect();
        for app in config.ignore_apps {
            ignore_apps.insert(app.to_lowercase());
        }

        let endpoint = format!("{}/events", config.server_url.trim_end_matches('/'));
        let auth_header = config.token.map(|t| format!("Bearer {t}"));
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(5))
            .build();

        Self {
            endpoint,
            auth_header,
            source: DEFAULT_SOURCE.to_string(),
            idle_threshold_sec: config.idle_threshold_sec,
            ignore_apps,
            max_buffer: DEFAULT_MAX_BUFFER,
            agent,
            last_window: None,
            is_idle: false,
            last_idle_sec: 0,
            offline: false,
            buffer: VecDeque::new(),
        }
    }

    pub fn tick(&mut self) {
        self.collect();
        self.flush();
    }

    fn collect(&mut self) {
        let idle_sec = win32::get_idle_seconds();

        if idle_sec >= self.idle_threshold_sec {
            self.last_idle_sec = idle_sec;
            if !self.is_idle {
                self.is_idle = true;
                self.enqueue("user.idle", json!({ "idleSec": idle_sec }));
            }
            return;
        }

        if self.is_idle {
            let away_sec = self.last_idle_sec;
            self.is_idle = false;
            self.last_idle_sec = 0;
            self.last_window = None;
            self.enqueue("user.active", json!({ "idleSec": away_sec }));
        }

        let Some(win) = win32::get_active_window() else {
            return;
        };
        if win.title.trim().is_empty() {
            return;
        }
        if self.ignore_apps.contains(&win.app.to_lowercase()) {
            return;
        }
        if self.last_window.as_ref() == Some(&win) {
            return;
        }

        self.enqueue(
            "window.focused",
            json!({ "app": win.app, "title": win.title }),
        );
        self.last_window = Some(win);
    }

    fn enqueue(&mut self, event_type: &'static str, data: Value) {
        self.buffer.push_back(NewEvent {
            event_type,
            source: self.source.clone(),
            ts: now_ms(),
            data,
        });
        while self.buffer.len() > self.max_buffer {
            self.buffer.pop_front();
        }
    }

    fn flush(&mut self) {
        while let Some(next) = self.buffer.front() {
            let body = match serde_json::to_string(next) {
                Ok(b) => b,
                Err(_) => {
                    self.buffer.pop_front();
                    continue;
                }
            };
            let mut req = self
                .agent
                .post(&self.endpoint)
                .set("Content-Type", "application/json");
            if let Some(auth) = &self.auth_header {
                req = req.set("Authorization", auth);
            }
            match req.send_string(&body) {
                Ok(_) => {
                    self.buffer.pop_front();
                    if self.offline {
                        self.offline = false;
                        println!("[kero-observer] 已重新连上服务端，继续上报。");
                    }
                }
                Err(err) => {
                    if !self.offline {
                        self.offline = true;
                        eprintln!(
                            "[kero-observer] 暂时连不上服务端 ({err})，事件将在内存中暂存（最多 {} 条）。",
                            self.max_buffer
                        );
                    }
                    break;
                }
            }
        }
    }
}
