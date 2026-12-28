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
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "shellexperiencehost.exe",
];

const IGNORE_TITLES: &[&str] = &["任务切换", "task switching", "program manager"];

const DEFAULT_SOURCE: &str = "windows-observer";
const DEFAULT_MAX_BUFFER: usize = 100;
const DWELL_MS: u64 = 2_000;
const BASE_BACKOFF_MS: u64 = 3_000;
const MAX_BACKOFF_MS: u64 = 30_000;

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

struct ConfirmedWindow {
    win: ActiveWindow,
    since_ms: u64,
}

struct PendingWindow {
    win: ActiveWindow,
    first_seen_ms: u64,
}

pub struct WindowObserver {
    endpoint: String,
    auth_header: Option<String>,
    source: String,
    idle_threshold_sec: u64,
    ignore_apps: HashSet<String>,
    max_buffer: usize,
    agent: ureq::Agent,
    current: Option<ConfirmedWindow>,
    pending: Option<PendingWindow>,
    is_idle: bool,
    last_idle_sec: u64,
    offline: bool,
    backoff_ms: u64,
    next_flush_ms: u64,
    buffer: VecDeque<NewEvent>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn strip_badge(s: &str, from_start: bool) -> &str {
    const PAIRS: &[(char, char)] = &[('(', ')'), ('[', ']'), ('（', '）'), ('【', '】')];
    let mut cur = s.trim();
    loop {
        let next = if from_start {
            cur.trim_start_matches(['*', '●', '•', ' '])
        } else {
            cur.trim_end_matches(['*', '●', '•', ' '])
        };
        cur = next;
        let hit = PAIRS.iter().find_map(|&(open, close)| {
            if from_start {
                let rest = cur.strip_prefix(open)?;
                let end = rest.find(close)?;
                is_count(&rest[..end]).then(|| &rest[end + close.len_utf8()..])
            } else {
                let rest = cur.strip_suffix(close)?;
                let pos = rest.rfind(open)?;
                is_count(&rest[pos + open.len_utf8()..]).then(|| &rest[..pos])
            }
        });
        match hit {
            Some(rest) => cur = rest,
            None => return cur.trim(),
        }
    }
}

fn is_count(s: &str) -> bool {
    let t = s.trim().trim_end_matches('+');
    !t.is_empty() && t.chars().all(|c| c.is_ascii_digit())
}

fn normalize_title(raw: &str) -> String {
    let clean = strip_badge(strip_badge(raw, true), false);
    clean.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_ignored_title(title: &str) -> bool {
    let lower = title.to_lowercase();
    IGNORE_TITLES.iter().any(|&t| lower == t)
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
            current: None,
            pending: None,
            is_idle: false,
            last_idle_sec: 0,
            offline: false,
            backoff_ms: 0,
            next_flush_ms: 0,
            buffer: VecDeque::new(),
        }
    }

    pub fn tick(&mut self) {
        let now = now_ms();
        self.collect(now);
        self.flush(now);
    }

    fn prev_duration_sec(&self, until_ms: u64) -> Option<u64> {
        self.current
            .as_ref()
            .map(|cur| until_ms.saturating_sub(cur.since_ms) / 1000)
    }

    fn collect(&mut self, now: u64) {
        let idle_sec = win32::get_idle_seconds();

        if idle_sec >= self.idle_threshold_sec {
            self.last_idle_sec = idle_sec;
            self.pending = None;
            if !self.is_idle {
                self.is_idle = true;
                let mut data = json!({ "idleSec": idle_sec });
                if let Some(dur) = self.prev_duration_sec(now) {
                    data["durationSec"] = json!(dur);
                }
                self.current = None;
                self.enqueue("user.idle", now, data);
            }
            return;
        }

        if self.is_idle {
            let away_sec = self.last_idle_sec;
            self.is_idle = false;
            self.last_idle_sec = 0;
            self.current = None;
            self.pending = None;
            self.enqueue("user.active", now, json!({ "idleSec": away_sec }));
        }

        let Some(mut win) = win32::get_active_window() else {
            self.pending = None;
            return;
        };
        if self.ignore_apps.contains(&win.app.to_lowercase()) {
            self.pending = None;
            return;
        }
        win.title = normalize_title(&win.title);
        if win.title.is_empty() || is_ignored_title(&win.title) {
            self.pending = None;
            return;
        }
        if self.current.as_ref().map(|c| &c.win) == Some(&win) {
            self.pending = None;
            return;
        }

        let confirmed_ts = match &self.pending {
            Some(p) if p.win == win => {
                if now.saturating_sub(p.first_seen_ms) >= DWELL_MS {
                    Some(p.first_seen_ms)
                } else {
                    None
                }
            }
            _ => {
                self.pending = Some(PendingWindow {
                    win,
                    first_seen_ms: now,
                });
                None
            }
        };

        let Some(first_seen_ms) = confirmed_ts else {
            return;
        };
        let Some(pending) = self.pending.take() else {
            return;
        };
        let mut data = json!({ "app": pending.win.app, "title": pending.win.title });
        if let Some(dur) = self.prev_duration_sec(first_seen_ms) {
            data["durationSec"] = json!(dur);
        }
        self.enqueue("window.focused", first_seen_ms, data);
        self.current = Some(ConfirmedWindow {
            win: pending.win,
            since_ms: first_seen_ms,
        });
    }

    fn enqueue(&mut self, event_type: &'static str, ts: u64, data: Value) {
        self.buffer.push_back(NewEvent {
            event_type,
            source: self.source.clone(),
            ts,
            data,
        });
        while self.buffer.len() > self.max_buffer {
            self.buffer.pop_front();
        }
    }

    fn flush(&mut self, now: u64) {
        if self.buffer.is_empty() || now < self.next_flush_ms {
            return;
        }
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
                    self.backoff_ms = 0;
                    self.next_flush_ms = 0;
                    if self.offline {
                        self.offline = false;
                        println!("[kero-observer] 已重新连上服务端，继续上报。");
                    }
                }
                Err(err) => {
                    self.backoff_ms = if self.backoff_ms == 0 {
                        BASE_BACKOFF_MS
                    } else {
                        (self.backoff_ms * 2).min(MAX_BACKOFF_MS)
                    };
                    self.next_flush_ms = now + self.backoff_ms;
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
