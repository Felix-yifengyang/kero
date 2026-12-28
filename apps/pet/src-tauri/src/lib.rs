use kero_observer::observer::{ObserverConfig, WindowObserver};
use serde::Serialize;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewWindow,
    WindowEvent,
};

const COMPACT_W: f64 = 108.0;
const COMPACT_H: f64 = 118.0;
const HALF_PET: f64 = 54.0;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PetStage {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    center_x: f64,
    win_x: f64,
    win_y: f64,
    pet_local_x: f64,
}

fn monitor_work_bounds(pet: &WebviewWindow) -> Option<(f64, f64, f64, f64, f64)> {
    let monitor = pet
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| pet.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let left = area.position.x as f64 / scale;
    let top = area.position.y as f64 / scale;
    let right = left + area.size.width as f64 / scale;
    let bottom = top + area.size.height as f64 / scale;
    Some((left, top, right, bottom, scale))
}

fn apply_pet_placement(
    pet: &WebviewWindow,
    center_x: f64,
    width: f64,
    height: f64,
) -> Result<PetStage, String> {
    let (left, top, right, bottom, scale) =
        monitor_work_bounds(pet).ok_or_else(|| "无法获取显示器工作区".to_string())?;
    let min_c = left + HALF_PET;
    let max_c = (right - HALF_PET).max(min_c);
    let clamped_center = center_x.clamp(min_c, max_c);
    let win_x = (clamped_center - width / 2.0).clamp(left, (right - width).max(left));
    let win_y = (bottom - height).max(top);

    let (cur_w, cur_h) = pet
        .outer_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((width, height));

    if (cur_w - width).abs() > 0.5 || (cur_h - height).abs() > 0.5 {
        if height > cur_h || width > cur_w {
            let _ = pet.set_position(LogicalPosition::new(win_x, win_y));
            let _ = pet.set_size(LogicalSize::new(width, height));
        } else {
            let _ = pet.set_size(LogicalSize::new(width, height));
            let _ = pet.set_position(LogicalPosition::new(win_x, win_y));
        }
    } else {
        let _ = pet.set_position(LogicalPosition::new(win_x, win_y));
    }

    Ok(PetStage {
        left,
        top,
        right,
        bottom,
        center_x: clamped_center,
        win_x,
        win_y,
        pet_local_x: clamped_center - win_x,
    })
}

fn place_chat_beside_pet(pet: &WebviewWindow, chat: &WebviewWindow) {
    let Ok(pet_pos) = pet.outer_position() else { return };
    let Ok(pet_size) = pet.outer_size() else { return };
    let Ok(chat_size) = chat.outer_size() else { return };
    let gap = 12i32;

    let mut x = pet_pos.x - chat_size.width as i32 - gap;
    let mut y = pet_pos.y + pet_size.height as i32 - chat_size.height as i32;

    if let Ok(Some(monitor)) = pet.current_monitor() {
        let mp = monitor.position();
        let ms = monitor.size();
        if x < mp.x {
            x = pet_pos.x + pet_size.width as i32 + gap;
        }
        let max_x = mp.x + ms.width as i32 - chat_size.width as i32;
        let max_y = mp.y + ms.height as i32 - chat_size.height as i32;
        x = x.clamp(mp.x, max_x.max(mp.x));
        y = y.clamp(mp.y, max_y.max(mp.y));
    }

    let _ = chat.set_position(PhysicalPosition::new(x, y));
}

#[tauri::command]
fn get_pet_stage(app: AppHandle) -> Result<PetStage, String> {
    let pet = app
        .get_webview_window("pet")
        .ok_or_else(|| "pet 窗口不存在".to_string())?;
    let (left, top, right, bottom, scale) =
        monitor_work_bounds(&pet).ok_or_else(|| "无法获取显示器工作区".to_string())?;
    let pos = pet.outer_position().map_err(|e| e.to_string())?;
    let size = pet.outer_size().map_err(|e| e.to_string())?;
    let win_x = pos.x as f64 / scale;
    let win_y = pos.y as f64 / scale;
    let width = size.width as f64 / scale;
    let center_x = win_x + width / 2.0;
    Ok(PetStage {
        left,
        top,
        right,
        bottom,
        center_x,
        win_x,
        win_y,
        pet_local_x: center_x - win_x,
    })
}

#[tauri::command]
fn place_pet_window(
    app: AppHandle,
    center_x: f64,
    width: f64,
    height: f64,
) -> Result<PetStage, String> {
    let pet = app
        .get_webview_window("pet")
        .ok_or_else(|| "pet 窗口不存在".to_string())?;
    apply_pet_placement(&pet, center_x, width, height)
}

#[tauri::command]
fn move_pet_window(app: AppHandle, x: f64, y: f64) -> Result<PetStage, String> {
    let pet = app
        .get_webview_window("pet")
        .ok_or_else(|| "pet 窗口不存在".to_string())?;
    let (left, top, right, bottom, scale) =
        monitor_work_bounds(&pet).ok_or_else(|| "无法获取显示器工作区".to_string())?;
    let (w, h) = pet
        .outer_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((COMPACT_W, COMPACT_H));
    let win_x = x.clamp(left, (right - w).max(left));
    let win_y = y.clamp(top, (bottom - h).max(top));
    let _ = pet.set_position(LogicalPosition::new(win_x, win_y));
    Ok(PetStage {
        left,
        top,
        right,
        bottom,
        center_x: win_x + w / 2.0,
        win_x,
        win_y,
        pet_local_x: w / 2.0,
    })
}

#[tauri::command]
fn focus_pet(app: AppHandle) {
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_focus();
    }
}

#[tauri::command]
fn open_pet_menu(app: AppHandle, walking: bool) -> Result<(), String> {
    let pet = app
        .get_webview_window("pet")
        .ok_or_else(|| "pet 窗口不存在".to_string())?;
    let walk_label = if walking { "暂停散步" } else { "继续散步" };
    let toggle_walk = MenuItem::with_id(&app, "pet_toggle_walk", walk_label, true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let open_history =
        MenuItem::with_id(&app, "pet_open_history", "往来信箱", true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(&app, "pet_quit", "退出", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let menu = MenuBuilder::new(&app)
        .items(&[&toggle_walk, &open_history, &quit])
        .build()
        .map_err(|e| e.to_string())?;
    pet.popup_menu(&menu).map_err(|e| e.to_string())
}

#[tauri::command]
fn show_chat(app: AppHandle) {
    if let (Some(pet), Some(chat)) = (app.get_webview_window("pet"), app.get_webview_window("chat"))
    {
        place_chat_beside_pet(&pet, &chat);
        let _ = chat.show();
        let _ = chat.set_focus();
    }
}

#[tauri::command]
fn hide_chat(app: AppHandle) {
    if let Some(chat) = app.get_webview_window("chat") {
        let _ = chat.hide();
    }
}

struct ObserverHandle {
    server_url: String,
    token: Option<String>,
    stop: Arc<(Mutex<bool>, Condvar)>,
}

impl ObserverHandle {
    fn stop(&self) {
        let (lock, cvar) = &*self.stop;
        if let Ok(mut done) = lock.lock() {
            *done = true;
            cvar.notify_all();
        }
    }
}

#[derive(Default)]
struct ObserverState(Mutex<Option<ObserverHandle>>);

#[tauri::command]
fn set_observer(
    state: tauri::State<'_, ObserverState>,
    enabled: bool,
    server_url: String,
    token: Option<String>,
) {
    let Ok(mut guard) = state.0.lock() else { return };
    let clean_url = server_url.trim().trim_end_matches('/').to_string();
    let clean_token = token.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    if !enabled || clean_url.is_empty() {
        if let Some(prev) = guard.take() {
            prev.stop();
        }
        return;
    }
    if let Some(cur) = guard.as_ref() {
        if cur.server_url == clean_url && cur.token == clean_token {
            return;
        }
    }
    if let Some(prev) = guard.take() {
        prev.stop();
    }

    let stop = Arc::new((Mutex::new(false), Condvar::new()));
    let thread_stop = Arc::clone(&stop);
    let thread_url = clean_url.clone();
    let thread_token = clean_token.clone();

    std::thread::spawn(move || {
        let mut obs = WindowObserver::new(ObserverConfig {
            server_url: thread_url,
            token: thread_token,
            idle_threshold_sec: 300,
            ignore_apps: Vec::new(),
        });
        let (lock, cvar) = &*thread_stop;
        loop {
            if lock.lock().map(|d| *d).unwrap_or(true) {
                break;
            }
            obs.tick();
            match lock.lock() {
                Ok(done) if !*done => {
                    let _ = cvar.wait_timeout(done, Duration::from_secs(1));
                }
                _ => break,
            }
        }
    });

    *guard = Some(ObserverHandle {
        server_url: clean_url,
        token: clean_token,
        stop,
    });
}

#[tauri::command]
fn toggle_chat(app: AppHandle) {
    if let Some(chat) = app.get_webview_window("chat") {
        if chat.is_visible().unwrap_or(false) {
            let _ = chat.hide();
        } else {
            show_chat(app);
        }
    }
}

fn toggle_pet(app: &AppHandle) {
    if let Some(pet) = app.get_webview_window("pet") {
        if pet.is_visible().unwrap_or(false) {
            let _ = pet.hide();
        } else {
            let _ = pet.show();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(ObserverState::default())
        .invoke_handler(tauri::generate_handler![
            get_pet_stage,
            place_pet_window,
            move_pet_window,
            focus_pet,
            open_pet_menu,
            set_observer,
            show_chat,
            hide_chat,
            toggle_chat
        ])
        .on_menu_event(|app, event| match event.id.as_ref() {
            "pet_toggle_walk" => {
                if let Some(pet) = app.get_webview_window("pet") {
                    let _ = pet.emit("pet:toggle-walk", ());
                }
            }
            "pet_open_history" => toggle_chat(app.clone()),
            "pet_quit" => app.exit(0),
            _ => {}
        })
        .on_window_event(|window, event| {
            if window.label() == "chat" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            if let Some(pet) = app.get_webview_window("pet") {
                if let Some((_left, _top, right, _bottom, _scale)) = monitor_work_bounds(&pet) {
                    let _ = apply_pet_placement(&pet, right - 96.0, COMPACT_W, COMPACT_H);
                }
            }

            let toggle_pet_item =
                MenuItem::with_id(app, "toggle_pet", "显示/隐藏桌宠", true, None::<&str>)?;
            let toggle_chat_item =
                MenuItem::with_id(app, "toggle_chat", "往来信箱", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = MenuBuilder::new(app)
                .items(&[&toggle_pet_item, &toggle_chat_item, &quit_item])
                .build()?;

            let mut builder = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle_pet" => toggle_pet(app),
                    "toggle_chat" => toggle_chat(app.clone()),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_chat(tray.app_handle().clone());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }
            let _tray = builder.build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running kero-pet");
}
