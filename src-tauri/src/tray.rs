use crate::desktop_integration::{is_autostart_enabled, set_autostart_enabled, DesktopCanvasState};
use crate::state::AppState;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tracing::{error, info};

pub const TRAY_ID: &str = "desktop-canvas-tray";

pub fn create_system_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let toggle_item = MenuItem::with_id(app, "toggle_mode", "Toggle Edit Mode", true, None::<&str>)?;
    let reconfigure_item = MenuItem::with_id(app, "reconfigure", "Reconfigure Canvas...", true, None::<&str>)?;
    let open_folder_item = MenuItem::with_id(app, "open_folder", "Open Canvas Folder", true, None::<&str>)?;
    let restore_wallpaper_item = MenuItem::with_id(
        app,
        "restore_wallpaper",
        "Restore original wallpaper",
        true,
        None::<&str>,
    )?;
    
    let autostart_state = is_autostart_enabled();
    let autostart_item = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        true,
        autostart_state,
        None::<&str>,
    )?;
    if let Ok(mut guard) = app.state::<AppState>().tray_autostart_item.lock() {
        *guard = Some(autostart_item.clone());
    }
    
    let quit_item = MenuItem::with_id(app, "quit", "Quit Desktop Canvas", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_item,
            &sep1,
            &reconfigure_item,
            &open_folder_item,
            &restore_wallpaper_item,
            &sep2,
            &autostart_item,
            &sep3,
            &quit_item,
        ],
    )?;

    let icon = app.default_window_icon().cloned().expect("Default window icon must be defined in tauri.conf.json");

    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .tooltip("Desktop Canvas")
        .on_menu_event(move |app_handle, event| {
            let id_str = event.id.as_ref();
            match id_str {
                "toggle_mode" => {
                    info!("Tray menu: Toggle Edit Mode triggered");
                    let _ = crate::ipc::commands::toggle_mode_internal(app_handle, None);
                }
                "reconfigure" => {
                    info!("Tray menu: Reconfigure Canvas triggered");
                    let _ = crate::ipc::commands::toggle_mode_internal(app_handle, Some("edit"));
                    let _ = app_handle.emit("show-wizard", ());
                }
                "open_folder" => {
                    info!("Tray menu: Open Canvas Folder triggered");
                    let canvas_folder = crate::state::persistence::get_app_data_dir();
                    let _ = std::fs::create_dir_all(&canvas_folder);
                    let _ = std::process::Command::new("explorer")
                        .arg(canvas_folder.to_string_lossy().to_string())
                        .spawn();
                }
                "restore_wallpaper" => {
                    info!("Tray menu: Restore original wallpaper triggered");
                    let app_clone = app_handle.clone();
                    let _ = app_handle.run_on_main_thread(move || {
                        crate::desktop_integration::hide_checklist_overlay(&app_clone);
                    });
                    if let Err(e) = crate::ipc::commands::restore_original_wallpaper_internal() {
                        error!("Failed to restore original wallpaper: {}", e);
                    }
                }
                "autostart" => {
                    let currently_enabled = is_autostart_enabled();
                    let new_state = !currently_enabled;
                    info!("Tray menu: Toggle autostart to {}", new_state);
                    if let Err(e) = set_autostart_enabled(new_state) {
                        error!("Failed to update autostart setting: {}", e);
                    } else {
                        let mut current = crate::state::load_settings();
                        current.autostart = new_state;
                        let _ = crate::state::save_settings(&current);
                        if let Ok(guard) = app_handle.state::<AppState>().tray_autostart_item.lock() {
                            if let Some(ref item) = *guard {
                                let _ = item.set_checked(new_state);
                            }
                        }
                    }
                }
                "quit" => {
                    info!("Tray menu: Quit Desktop Canvas triggered");
                    let app_clone = app_handle.clone();
                    let _ = app_handle.run_on_main_thread(move || {
                        crate::desktop_integration::hide_checklist_overlay(&app_clone);
                    });
                    let state = app_handle.state::<AppState>();
                    let is_edit = state
                        .state_machine
                        .lock()
                        .map(|sm| sm.current_state != DesktopCanvasState::WallpaperMode)
                        .unwrap_or(false);
                    if is_edit {
                        state
                            .quit_requested
                            .store(true, std::sync::atomic::Ordering::SeqCst);
                        let _ = app_handle.emit("request-save-before-quit", ());
                        let handle_clone = app_handle.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(650));
                            handle_clone.exit(0);
                            std::thread::sleep(std::time::Duration::from_millis(500));
                            std::process::exit(0);
                        });
                    } else {
                        let handle_clone = app_handle.clone();
                        handle_clone.exit(0);
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(400));
                            std::process::exit(0);
                        });
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let state = app.state::<AppState>();
                let now = std::time::Instant::now();
                let allow = {
                    let mut guard = state
                        .last_tray_toggle
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let ok = guard
                        .map(|prev| now.duration_since(prev) >= std::time::Duration::from_millis(350))
                        .unwrap_or(true);
                    if ok {
                        *guard = Some(now);
                    }
                    ok
                };
                if allow {
                    info!("Tray icon left clicked - toggling mode");
                    let _ = crate::ipc::commands::toggle_mode_internal(app, None);
                }
            }
        })
        .build(app)?;

    Ok(())
}
