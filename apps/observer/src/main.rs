mod observer;
mod win32;

use observer::{ObserverConfig, WindowObserver};
use std::env;
use std::fs;
use std::thread;
use std::time::Duration;

fn load_env_file() {
    let Ok(mut dir) = env::current_dir() else {
        return;
    };
    let mut env_path = None;
    for _ in 0..=4 {
        let candidate = dir.join(".env");
        if candidate.is_file() {
            env_path = Some(candidate);
            break;
        }
        if !dir.pop() {
            break;
        }
    }
    let Some(path) = env_path else { return };
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() || env::var_os(key).is_some() {
            continue;
        }
        let mut val = val.trim();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = &val[1..val.len() - 1];
        }
        env::set_var(key, val);
    }
}

fn env_trimmed(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_positive_u64(name: &str, fallback: u64) -> u64 {
    env_trimmed(name)
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(fallback)
}

fn main() {
    load_env_file();

    let server_url =
        env_trimmed("KERO_SERVER_URL").unwrap_or_else(|| "http://127.0.0.1:3210".to_string());
    let token = env_trimmed("KERO_TOKEN");
    let poll_ms = parse_positive_u64("KERO_POLL_MS", 3_000);
    let idle_threshold_sec = parse_positive_u64("KERO_IDLE_SECONDS", 300);
    let ignore_apps: Vec<String> = env::var("KERO_IGNORE_APPS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let interval_label = if poll_ms % 1000 == 0 {
        format!("{}s", poll_ms / 1000)
    } else {
        format!("{poll_ms}ms")
    };
    println!(
        "[kero-observer] 已启动 → {}/events（每 {interval_label}）",
        server_url.trim_end_matches('/')
    );

    let mut observer = WindowObserver::new(ObserverConfig {
        server_url,
        token,
        idle_threshold_sec,
        ignore_apps,
    });

    let sleep_dur = Duration::from_millis(poll_ms);
    loop {
        observer.tick();
        thread::sleep(sleep_dur);
    }
}
