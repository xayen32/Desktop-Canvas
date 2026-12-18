pub mod desktop_integration;
pub mod ipc;
pub mod state;
pub mod tray;

pub use desktop_integration::*;
pub use ipc::*;
pub use state::*;

use ipc::commands::{
    apply_wallpaper_snapshot, confirm_quit, export_png_image, get_display_bounds, get_mode,
    get_settings, get_startup_warnings, hide_checklist_overlay_cmd, import_image, load_canvas,
    read_asset, restore_original_wallpaper, save_canvas, sync_checklist_overlay_regions,
    toggle_fullscreen, toggle_mode, update_settings,
};
use std::path::PathBuf;
use tauri::{Emitter, Manager};
use tracing::{error, info, Level};
use tracing_subscriber::FmtSubscriber;

fn init_logging() -> Result<(), Box<dyn std::error::Error>> {
    let log_dir = if let Ok(override_dir) = std::env::var("DESKTOP_CANVAS_DEV_APPDATA_OVERRIDE") {
        PathBuf::from(override_dir).join("logs")
    } else if let Some(app_data) = dirs::data_dir() {
        app_data.join("DesktopCanvas").join("logs")
    } else {
        PathBuf::from("logs")
    };

    let _ = std::fs::create_dir_all(&log_dir);

    // Prune old log files, keeping only the 7 most recent
    if let Ok(entries) = std::fs::read_dir(&log_dir) {
        let mut log_files: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.starts_with("shell.log"))
                        .unwrap_or(false)
            })
            .collect();
        log_files.sort();
        if log_files.len() > 7 {
            let to_remove = log_files.len() - 7;
            for f in log_files.iter().take(to_remove) {
                let _ = std::fs::remove_file(f);
            }
        }
    }

    let file_appender = tracing_appender::rolling::daily(&log_dir, "shell.log");
    let (non_blocking, _guard) = tracing_appender::non_blocking(file_appender);

    let max_level = if cfg!(debug_assertions) {
        Level::DEBUG
    } else {
        Level::INFO
    };

    let subscriber = FmtSubscriber::builder()
        .with_max_level(max_level)
        .with_writer(non_blocking)
        .finish();

    Box::leak(Box::new(_guard));

    let _ = tracing::subscriber::set_global_default(subscriber);
    info!("Logging initialized in directory: {:?}", log_dir);
    Ok(())
}

pub fn run() {
    let _ = init_logging();
    info!("Starting Desktop Canvas Native Shell v1.0.0");

    let initial_settings = load_settings();
    info!(
        "Loaded settings on launch: first_run_completed={}",
        initial_settings.first_run_completed
    );

    let args: Vec<String> = std::env::args().collect();
    let is_autostart = args.iter().any(|arg| arg == "--autostart");
    desktop_integration::check_and_migrate_autostart();

    let app_state = AppState::new();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            info!("Secondary Desktop Canvas instance launched. Bringing Studio Edit Mode window to foreground...");
            let _ = ipc::commands::toggle_mode_internal(app, Some("edit"));
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let state = app.state::<AppState>();
                        let now = std::time::Instant::now();
                        let should_toggle = {
                            let mut last_guard = state
                                .last_hotkey_toggle
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            let elapsed_ok = last_guard
                                .map(|prev| now.duration_since(prev) >= std::time::Duration::from_millis(250))
                                .unwrap_or(true);
                            if elapsed_ok {
                                *last_guard = Some(now);
                                true
                            } else {
                                false
                            }
                        };
                        if should_toggle {
                            info!("Global shortcut {:?} pressed, toggling mode...", shortcut);
                            let _ = ipc::commands::toggle_mode_internal(app, None);
                        }
                    }
                })
                .build(),
        )
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_settings,
            get_startup_warnings,
            confirm_quit,
            update_settings,
            apply_wallpaper_snapshot,
            export_png_image,
            restore_original_wallpaper,
            get_mode,
            toggle_mode,
            toggle_fullscreen,
            get_display_bounds,
            import_image,
            read_asset,
            save_canvas,
            load_canvas,
            sync_checklist_overlay_regions,
            ipc::commands::patch_checklist_notes,
            hide_checklist_overlay_cmd,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() != "main" {
                    let _ = window.hide();
                    return;
                }
                let app = window.app_handle().clone();
                let is_edit = app
                    .state::<AppState>()
                    .state_machine
                    .lock()
                    .map(|sm| sm.current_state != desktop_integration::DesktopCanvasState::WallpaperMode)
                    .unwrap_or(false);
                if is_edit {
                    info!("Window CloseRequested in Edit Mode: requesting frontend flush & wallpaper sync");
                    let _ = app.emit("request-toggle-mode", ());
                } else {
                    info!("Window CloseRequested in Wallpaper Mode: hiding window");
                    let _ = ipc::commands::toggle_mode_internal(&app, Some("wallpaper"));
                }
            }
        })
        .setup(move |app| {
            info!("Running Tauri application setup...");
            let handle = app.handle();

            if let Err(e) = tray::create_system_tray(handle) {
                error!("Failed to create system tray: {}", e);
            } else {
                info!("System tray created successfully");
            }

            // Register initial global hotkeys and retain any startup conflict warnings for frontend pickup
            let startup_warnings = ipc::commands::re_register_hotkeys(
                handle,
                &initial_settings.hotkey,
                initial_settings.hotkey_secondary.as_deref().unwrap_or(""),
            );
            if !startup_warnings.is_empty() {
                if let Ok(mut guard) = app.state::<AppState>().startup_warnings.lock() {
                    *guard = startup_warnings;
                }
            }

            if let Some(overlay_win) = desktop_integration::ensure_checklist_overlay_window(handle) {
                let _ = overlay_win.hide();
                info!("Initialized desktop checklist overlay window cleanly on startup.");
            }

            let is_silent_autostart = is_autostart && initial_settings.first_run_completed;
            if is_silent_autostart {
                info!("Launched via --autostart silently; staying in WallpaperMode with window hidden.");
                {
                    let state = app.state::<AppState>();
                    let mut sm = state.state_machine.lock().unwrap();
                    sm.current_state = desktop_integration::DesktopCanvasState::WallpaperMode;
                }
                let handle_clone = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if desktop_integration::ensure_checklist_overlay_window(&handle_clone).is_some() {
                        let _ = handle_clone.emit_to(
                            desktop_integration::CHECKLIST_OVERLAY_LABEL,
                            "sync-checklists",
                            (),
                        );
                    }
                });
            } else {
                let main_window = app.get_webview_window("main");
                info!("app.get_webview_window('main') result: {:?}", main_window.is_some());
                if let Some(window) = main_window {
                    ipc::commands::focus_main_studio_window(handle, &window, true);
                    info!("Desktop Canvas main studio window displayed in complete fullscreen and focused successfully.");
                } else {
                    error!("CRITICAL: get_webview_window('main') returned None!");
                }
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Error while running Desktop Canvas application");
}
