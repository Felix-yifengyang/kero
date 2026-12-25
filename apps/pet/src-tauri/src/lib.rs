use tauri::menu::{MenuBuilder, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow, WindowEvent};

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
fn show_chat(app: AppHandle) {
    if let (Some(pet), Some(chat)) = (app.get_webview_window("pet"), app.get_webview_window("chat")) {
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
        .invoke_handler(tauri::generate_handler![show_chat, hide_chat, toggle_chat])
        .on_window_event(|window, event| {
            if window.label() == "chat" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let toggle_pet_item = MenuItem::with_id(app, "toggle_pet", "显示/隐藏桌宠", true, None::<&str>)?;
            let toggle_chat_item = MenuItem::with_id(app, "toggle_chat", "打开/收起对话", true, None::<&str>)?;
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
