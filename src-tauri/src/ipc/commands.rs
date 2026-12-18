use crate::desktop_integration::{
    apply_checklist_overlay_regions, ensure_checklist_overlay_window, get_display_topology,
    hide_checklist_overlay, trim_working_set_memory, DesktopCanvasState, DisplayTopology,
    OverlayCardRegion,
};
use crate::state::{
    import_image_bytes, load_canvas_state, load_settings, patch_checklist_notes as persist_patch_checklists,
    save_canvas_state_with_options, save_settings, AppState, AssetReference, CanvasStateSchema,
    OriginalWallpaper, SettingsPatch, SettingsSchema, TextNoteSchema,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tracing::{info, warn};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsResponse {
    pub settings: SettingsSchema,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OkResponse {
    pub ok: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeResponse {
    pub ok: bool,
    pub mode: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModeChangedPayload {
    pub mode: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSavedResponse {
    pub ok: bool,
    pub saved_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLoadedResponse {
    pub state: CanvasStateSchema,
}

#[tauri::command]
pub fn get_settings() -> Result<SettingsResponse, String> {
    let settings = load_settings();
    Ok(SettingsResponse {
        settings,
        warnings: Vec::new(),
    })
}

/// Normalizes user-entered or recorded hotkey strings into `tauri_plugin_global_shortcut` syntax.
pub fn normalize_hotkey(raw: &str) -> String {
    let parts: Vec<String> = raw
        .split('+')
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .map(|part| {
            let lower = part.to_ascii_lowercase();
            match lower.as_str() {
                "ctrl" | "control" | "controlleft" | "controlright" => "Ctrl".to_string(),
                "alt" | "option" | "altleft" | "altright" => "Alt".to_string(),
                "shift" | "shiftleft" | "shiftright" => "Shift".to_string(),
                "win" | "super" | "meta" | "cmd" | "command" => "Super".to_string(),
                "esc" | "escape" => "Escape".to_string(),
                "space" | "spacebar" => "Space".to_string(),
                "del" | "delete" => "Delete".to_string(),
                "ins" | "insert" => "Insert".to_string(),
                "pgup" | "pageup" => "PageUp".to_string(),
                "pgdn" | "pagedown" => "PageDown".to_string(),
                "up" | "arrowup" => "Up".to_string(),
                "down" | "arrowdown" => "Down".to_string(),
                "left" | "arrowleft" => "Left".to_string(),
                "right" | "arrowright" => "Right".to_string(),
                _ if lower.starts_with('f') && lower[1..].parse::<u8>().is_ok() => {
                    lower.to_ascii_uppercase()
                }
                _ if part.len() == 1 && part.is_ascii() => part.to_ascii_uppercase(),
                _ => {
                    let mut chars = part.chars();
                    match chars.next() {
                        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                        None => String::new(),
                    }
                }
            }
        })
        .collect();
    parts.join("+")
}

pub fn re_register_hotkeys(app: &AppHandle, primary: &str, secondary: &str) -> Vec<String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
    let _ = app.global_shortcut().unregister_all();
    let mut warnings: Vec<String> = Vec::new();
    let mut conflicts: Vec<String> = Vec::new();
    let mut registered: Vec<String> = Vec::new();

    let norm_primary = normalize_hotkey(primary);
    let norm_secondary = normalize_hotkey(secondary);

    let mut entries: Vec<String> = Vec::new();
    if !norm_primary.is_empty() {
        entries.push(norm_primary.clone());
    }
    if !norm_secondary.is_empty() && norm_secondary != norm_primary {
        entries.push(norm_secondary);
    }

    for hk in &entries {
        match hk.parse::<Shortcut>() {
            Ok(s) => {
                if let Err(e) = app.global_shortcut().register(s) {
                    warn!("Failed to re-register hotkey '{}': {}", hk, e);
                    conflicts.push(hk.clone());
                } else {
                    info!("Re-registered global hotkey: {}", hk);
                    registered.push(hk.clone());
                }
            }
            Err(e) => {
                warn!("Invalid hotkey format '{}': {}", hk, e);
                conflicts.push(hk.clone());
            }
        }
    }

    // Ensure the user ALWAYS has an active toggle shortcut if all configured hotkeys failed/conflicted
    if registered.is_empty() {
        for fallback in ["F8", "Ctrl+Shift+F8", "Alt+F8"] {
            if let Ok(s) = fallback.parse::<Shortcut>() {
                if app.global_shortcut().register(s).is_ok() {
                    info!("Registered automatic fallback global hotkey: {}", fallback);
                    registered.push(fallback.to_string());
                    break;
                }
            }
        }
    }

    if !conflicts.is_empty() {
        let active_note = if !registered.is_empty() {
            format!(" — using {} as active shortcut", registered.join(" / "))
        } else {
            " – change it in Canvas settings".to_string()
        };
        for bad in &conflicts {
            let msg = format!("{} is unavailable/used by another app{}", bad, active_note);
            warnings.push(msg.clone());
            let _ = app.emit("hotkey-failed", msg);
        }
    }

    if let Some(tray) = app.tray_by_id(crate::tray::TRAY_ID) {
        if !conflicts.is_empty() && !registered.is_empty() {
            let _ = tray.set_tooltip(Some(format!(
                "Desktop Canvas (Conflict: {} | Active: {})",
                conflicts.join(", "),
                registered.join(" / ")
            )));
        } else if !conflicts.is_empty() {
            let _ = tray.set_tooltip(Some(format!(
                "Desktop Canvas (Hotkey conflict: {})",
                conflicts.join(", ")
            )));
        } else if !registered.is_empty() {
            let _ = tray.set_tooltip(Some(format!(
                "Desktop Canvas (Toggle: {})",
                registered.join(" / ")
            )));
        } else {
            let _ = tray.set_tooltip(Some("Desktop Canvas"));
        }
    }

    warnings
}

#[tauri::command]
pub fn get_startup_warnings(app: AppHandle) -> Vec<String> {
    let state = app.state::<AppState>();
    let mut guard = state.startup_warnings.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}

#[tauri::command]
pub fn confirm_quit(app: AppHandle) {
    info!("Frontend confirmed quit flush; exiting process.");
    app.exit(0);
}

#[tauri::command]
pub async fn update_settings(app: AppHandle, mut patch: SettingsPatch) -> Result<SettingsResponse, String> {
    let re_register = patch.hotkey.is_some() || patch.hotkey_secondary.is_some();

    if let Some(ref hk) = patch.hotkey {
        let norm = normalize_hotkey(hk);
        if norm.is_empty() {
            return Err("Primary global shortcut cannot be empty".into());
        }
        norm.parse::<tauri_plugin_global_shortcut::Shortcut>()
            .map_err(|_| format!("'{}' is not a valid shortcut (e.g. F8 or Ctrl+Alt+D)", norm))?;
        patch.hotkey = Some(norm);
    }

    if let Some(ref hk2) = patch.hotkey_secondary {
        let norm = normalize_hotkey(hk2);
        if !norm.is_empty() {
            norm.parse::<tauri_plugin_global_shortcut::Shortcut>()
                .map_err(|_| format!("'{}' is not a valid secondary shortcut", norm))?;
        }
        patch.hotkey_secondary = Some(norm);
    }

    let autostart_update = patch.autostart;
    tauri::async_runtime::spawn_blocking(move || {
        let mut current = load_settings();
        current.apply_patch(patch);

        if let Some(ref sec) = current.hotkey_secondary {
            if sec.eq_ignore_ascii_case(&current.hotkey) {
                current.hotkey_secondary = None;
            }
        }

        save_settings(&current)?;

        if let Some(enabled) = autostart_update {
            if let Err(e) = crate::desktop_integration::set_autostart_enabled(enabled) {
                warn!("Failed to update autostart setting in registry: {}", e);
            } else {
                let item_opt = app
                    .state::<AppState>()
                    .tray_autostart_item
                    .lock()
                    .ok()
                    .and_then(|guard| guard.clone());
                if let Some(item) = item_opt {
                    let _ = item.set_checked(enabled);
                }
            }
        }

        let warnings = if re_register {
            let sec_str = current.hotkey_secondary.as_deref().unwrap_or("");
            re_register_hotkeys(&app, &current.hotkey, sec_str)
        } else {
            Vec::new()
        };

        info!("Settings updated successfully");
        Ok(SettingsResponse {
            settings: current,
            warnings,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(windows)]
pub fn query_current_wallpaper() -> Result<OriginalWallpaper, String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::WIN32_ERROR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER};

    unsafe {
        let mut path_buf = [0u16; 1024];
        let res = SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            path_buf.len() as u32,
            Some(path_buf.as_mut_ptr() as *mut core::ffi::c_void),
            windows::Win32::UI::WindowsAndMessaging::SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
        if res.is_err() {
            return Err("Failed to query SPI_GETDESKWALLPAPER".into());
        }
        let len = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
        let path = String::from_utf16_lossy(&path_buf[..len]);

        let mut style = "10".to_string();
        let mut tile = "0".to_string();

        let subkey = HSTRING::from(r"Control Panel\Desktop");
        let mut hkey = Default::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        ) == WIN32_ERROR(0) {
            let mut data_type = REG_VALUE_TYPE(0);
            let mut val_buf = [0u16; 64];
            let mut val_len = (val_buf.len() * 2) as u32;
            let name_style = HSTRING::from("WallpaperStyle");
            if RegQueryValueExW(
                hkey,
                PCWSTR(name_style.as_ptr()),
                None,
                Some(&mut data_type),
                Some(val_buf.as_mut_ptr() as *mut u8),
                Some(&mut val_len),
            ) == WIN32_ERROR(0)
                && val_len > 0
            {
                let chars_len = val_len as usize / 2;
                let end = val_buf[..chars_len].iter().position(|&c| c == 0).unwrap_or(chars_len);
                style = String::from_utf16_lossy(&val_buf[..end]);
            }

            let mut tile_buf = [0u16; 64];
            let mut tile_len = (tile_buf.len() * 2) as u32;
            let name_tile = HSTRING::from("TileWallpaper");
            if RegQueryValueExW(
                hkey,
                PCWSTR(name_tile.as_ptr()),
                None,
                Some(&mut data_type),
                Some(tile_buf.as_mut_ptr() as *mut u8),
                Some(&mut tile_len),
            ) == WIN32_ERROR(0)
                && tile_len > 0
            {
                let chars_len = tile_len as usize / 2;
                let end = tile_buf[..chars_len].iter().position(|&c| c == 0).unwrap_or(chars_len);
                tile = String::from_utf16_lossy(&tile_buf[..end]);
            }

            let _ = RegCloseKey(hkey);
        }

        Ok(OriginalWallpaper { path, style, tile })
    }
}

pub fn restore_original_wallpaper_internal() -> Result<(), String> {
    let settings = load_settings();
    let original = settings
        .original_wallpaper
        .ok_or_else(|| "No original wallpaper saved".to_string())?;

    #[cfg(windows)]
    unsafe {
        use windows::core::{HSTRING, PCWSTR};
        use windows::Win32::Foundation::WIN32_ERROR;
        use windows::Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegSetValueExW, HKEY_CURRENT_USER, KEY_WRITE, REG_SZ,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SPI_SETDESKWALLPAPER,
            SPIF_SENDCHANGE, SPIF_UPDATEINIFILE,
        };

        let subkey = HSTRING::from(r"Control Panel\Desktop");
        let mut hkey = Default::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_WRITE,
            &mut hkey,
        ) == WIN32_ERROR(0) {
            let style_hstring = HSTRING::from(&original.style);
            let style_bytes_len = (style_hstring.len() + 1) * 2;
            let style_name = HSTRING::from("WallpaperStyle");
            let _ = RegSetValueExW(
                hkey,
                PCWSTR(style_name.as_ptr()),
                0,
                REG_SZ,
                Some(std::slice::from_raw_parts(
                    style_hstring.as_ptr() as *const u8,
                    style_bytes_len,
                )),
            );

            let tile_hstring = HSTRING::from(&original.tile);
            let tile_bytes_len = (tile_hstring.len() + 1) * 2;
            let tile_name = HSTRING::from("TileWallpaper");
            let _ = RegSetValueExW(
                hkey,
                PCWSTR(tile_name.as_ptr()),
                0,
                REG_SZ,
                Some(std::slice::from_raw_parts(
                    tile_hstring.as_ptr() as *const u8,
                    tile_bytes_len,
                )),
            );

            let _ = RegCloseKey(hkey);
        }

        let path_wide: Vec<u16> = original.path.encode_utf16().chain(std::iter::once(0)).collect();
        let res = SystemParametersInfoW(
            SPI_SETDESKWALLPAPER,
            0,
            Some(path_wide.as_ptr() as *mut core::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(SPIF_UPDATEINIFILE.0 | SPIF_SENDCHANGE.0),
        );
        if let Err(e) = res {
            warn!("SystemParametersInfoW failed when restoring original wallpaper: {}", e);
            return Err(format!("Failed to restore wallpaper: {}", e));
        }
        info!("Restored original wallpaper to: {}", original.path);
    }
    Ok(())
}

#[tauri::command]
pub async fn restore_original_wallpaper(app: AppHandle) -> Result<OkResponse, String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        hide_checklist_overlay(&app_clone);
    });
    tauri::async_runtime::spawn_blocking(|| {
        restore_original_wallpaper_internal()?;
        Ok(OkResponse { ok: true })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn apply_wallpaper_snapshot(request: tauri::ipc::Request<'_>) -> Result<OkResponse, String> {
    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(val) => {
            if let Some(b64) = val.get("base64Png").or_else(|| val.get("base64_png")).and_then(|v| v.as_str()) {
                use base64::Engine;
                let clean_base64 = if let Some(idx) = b64.find(',') {
                    &b64[idx + 1..]
                } else {
                    &b64
                };
                base64::engine::general_purpose::STANDARD
                    .decode(clean_base64)
                    .map_err(|e| format!("Failed to decode base64 wallpaper PNG: {}", e))?
            } else if let Some(bytes_val) = val.get("bytes").and_then(|v| v.as_array()) {
                bytes_val.iter().filter_map(|v| v.as_u64().map(|n| n as u8)).collect()
            } else {
                return Err("No valid wallpaper image data found in request".to_string());
            }
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut settings = load_settings();
        if settings.original_wallpaper.is_none() {
            #[cfg(windows)]
            if let Ok(orig) = query_current_wallpaper() {
                let is_our_wallpaper = orig.path.to_lowercase().contains("desktopcanvas");
                if !is_our_wallpaper {
                    info!("Backing up original desktop wallpaper: {:?}", orig);
                    settings.original_wallpaper = Some(orig);
                    let _ = save_settings(&settings);
                }
            }
        }

        let target_dir = crate::state::persistence::get_app_data_dir();
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;

        static SNAPSHOT_INDEX: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
        let idx = SNAPSHOT_INDEX.fetch_add(1, std::sync::atomic::Ordering::SeqCst) % 2;
        let target_path = target_dir.join(format!("wallpaper_{}.png", idx));

        crate::state::persistence::atomic_write_bytes(&target_path, &bytes)
            .map_err(|e| format!("Failed to write wallpaper image: {}", e))?;

        #[cfg(windows)]
        unsafe {
            use windows::core::{HSTRING, PCWSTR};
            use windows::Win32::Foundation::WIN32_ERROR;
            use windows::Win32::System::Registry::{
                RegCloseKey, RegOpenKeyExW, RegSetValueExW, HKEY_CURRENT_USER, KEY_WRITE, REG_SZ,
            };

            let topology = get_display_topology();
            let (style, tile) = if topology.monitors.len() > 1 {
                ("22", "0")
            } else {
                ("10", "0")
            };

            let subkey = HSTRING::from(r"Control Panel\Desktop");
            let mut hkey = Default::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                0,
                KEY_WRITE,
                &mut hkey,
            ) == WIN32_ERROR(0) {
                let style_hstring = HSTRING::from(style);
                let style_bytes_len = (style_hstring.len() + 1) * 2;
                let style_name = HSTRING::from("WallpaperStyle");
                let _ = RegSetValueExW(
                    hkey,
                    PCWSTR(style_name.as_ptr()),
                    0,
                    REG_SZ,
                    Some(std::slice::from_raw_parts(
                        style_hstring.as_ptr() as *const u8,
                        style_bytes_len,
                    )),
                );

                let tile_hstring = HSTRING::from(tile);
                let tile_bytes_len = (tile_hstring.len() + 1) * 2;
                let tile_name = HSTRING::from("TileWallpaper");
                let _ = RegSetValueExW(
                    hkey,
                    PCWSTR(tile_name.as_ptr()),
                    0,
                    REG_SZ,
                    Some(std::slice::from_raw_parts(
                        tile_hstring.as_ptr() as *const u8,
                        tile_bytes_len,
                    )),
                );

                let _ = RegCloseKey(hkey);
            }

            use windows::Win32::UI::WindowsAndMessaging::{
                SystemParametersInfoW, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
                SPI_SETDESKWALLPAPER, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE,
            };

            let path_str = target_path.to_string_lossy();
            let path_wide: Vec<u16> = path_str.encode_utf16().chain(std::iter::once(0)).collect();

            let spi_res = SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                Some(path_wide.as_ptr() as *mut core::ffi::c_void),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(SPIF_UPDATEINIFILE.0 | SPIF_SENDCHANGE.0),
            );
            if let Err(e) = spi_res {
                warn!("SystemParametersInfoW failed when setting wallpaper: {}", e);
                return Err(format!("Failed to apply wallpaper snapshot: {}", e));
            }
            info!("Successfully synchronized Windows desktop wallpaper to {:?}", target_path);
        }

        Ok(OkResponse { ok: true })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

pub fn focus_main_studio_window(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    want_fullscreen: bool,
) {
    let _ = window.set_fullscreen(want_fullscreen);
    let _ = window.show();
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }

    #[cfg(windows)]
    if let Ok(h) = window.hwnd() {
        unsafe {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
            use windows::Win32::UI::WindowsAndMessaging::{
                BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId,
                SetForegroundWindow, ShowWindow, SW_SHOW,
            };

            let win_hwnd = HWND(h.0 as *mut core::ffi::c_void);
            let foreground_hwnd = GetForegroundWindow();
            let foreground_tid = GetWindowThreadProcessId(foreground_hwnd, None);
            let current_tid = GetCurrentThreadId();

            if foreground_tid != 0 && foreground_tid != current_tid {
                let _ = AttachThreadInput(current_tid, foreground_tid, true);
                let _ = ShowWindow(win_hwnd, SW_SHOW);
                let _ = BringWindowToTop(win_hwnd);
                let _ = SetForegroundWindow(win_hwnd);
                let _ = AttachThreadInput(current_tid, foreground_tid, false);
            } else {
                let _ = ShowWindow(win_hwnd, SW_SHOW);
                let _ = BringWindowToTop(win_hwnd);
                let _ = SetForegroundWindow(win_hwnd);
            }
        }
    }

    // Focus WebView2 after Win32 window activation so Escape/shortcuts work immediately
    let _ = window.set_focus();
    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let handle_for_main = app_clone.clone();
        let _ = app_clone.run_on_main_thread(move || {
            if let Some(w) = handle_for_main.get_webview_window("main") {
                if w.is_visible().unwrap_or(false) {
                    let _ = w.set_focus();
                }
            }
        });
    });
}

fn apply_mode_window_changes(app: &AppHandle, new_mode: &str) {
    let want_fullscreen = app
        .state::<AppState>()
        .is_fullscreen
        .lock()
        .map(|g| *g)
        .unwrap_or(true);

    if new_mode == "wallpaper" {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_always_on_top(false);
            let _ = window.hide();
            trim_working_set_memory();
        }
        if ensure_checklist_overlay_window(app).is_some() {
            let _ = app.emit_to(
                crate::desktop_integration::CHECKLIST_OVERLAY_LABEL,
                "sync-checklists",
                (),
            );
        }
        return;
    }

    hide_checklist_overlay(app);

    if let Some(window) = app.get_webview_window("main") {
        focus_main_studio_window(app, &window, want_fullscreen);
    } else {
        warn!("Main webview window not found when toggling mode! Re-creating Studio window...");
        let builder = tauri::WebviewWindowBuilder::new(
            app,
            "main",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("Desktop Canvas")
        .decorations(false)
        .fullscreen(want_fullscreen)
        .visible(true);
        if let Ok(win) = builder.build() {
            focus_main_studio_window(app, &win, want_fullscreen);
        }
    }
}

pub fn toggle_mode_internal(app: &AppHandle, target: Option<&str>) -> Result<ModeResponse, String> {
    let state = app.state::<AppState>();

    let (new_mode, request_frontend) = {
        let mut sm = state.state_machine.lock().map_err(|e| e.to_string())?;

        // Request frontend to persist canvas and snapshot before entering wallpaper mode
        if target.is_none() && sm.current_state != DesktopCanvasState::WallpaperMode {
            ("wallpaper".to_string(), true)
        } else {
            let mode = match target {
                Some("wallpaper") => {
                    sm.current_state = DesktopCanvasState::WallpaperMode;
                    "wallpaper"
                }
                Some("edit") => {
                    sm.current_state = DesktopCanvasState::EditMode;
                    "edit"
                }
                _ => {
                    if sm.current_state == DesktopCanvasState::WallpaperMode {
                        sm.current_state = DesktopCanvasState::EditMode;
                        "edit"
                    } else {
                        sm.current_state = DesktopCanvasState::WallpaperMode;
                        "wallpaper"
                    }
                }
            };
            (mode.to_string(), false)
        }
    };

    if request_frontend {
        info!("In Edit Mode: emitting request-toggle-mode to frontend for seamless wallpaper sync");
        let _ = app.emit("request-toggle-mode", ());
        return Ok(ModeResponse {
            ok: true,
            mode: "wallpaper".to_string(),
        });
    }

    info!("Toggling Desktop Canvas mode to: {}", new_mode);

    let app_handle = app.clone();
    let mode_str = new_mode.clone();
    let _ = app.run_on_main_thread(move || {
        apply_mode_window_changes(&app_handle, &mode_str);
    });

    let _ = app.emit(
        "mode-changed",
        ModeChangedPayload {
            mode: new_mode.clone(),
        },
    );

    Ok(ModeResponse {
        ok: true,
        mode: new_mode,
    })
}

#[tauri::command]
pub fn toggle_mode(
    app: AppHandle,
    _state: State<'_, AppState>,
    target: Option<String>,
) -> Result<ModeResponse, String> {
    toggle_mode_internal(&app, target.as_deref())
}

#[tauri::command]
pub fn get_mode(app: AppHandle) -> Result<ModeResponse, String> {
    let state = app.state::<AppState>();
    let sm = state.state_machine.lock().map_err(|e| e.to_string())?;
    let mode_str = match sm.current_state {
        DesktopCanvasState::WallpaperMode => "wallpaper",
        _ => "edit",
    };
    Ok(ModeResponse {
        ok: true,
        mode: mode_str.to_string(),
    })
}

#[tauri::command]
pub fn get_display_bounds() -> Result<DisplayTopology, String> {
    Ok(get_display_topology())
}

#[tauri::command]
pub async fn import_image(base64_data: String, mime_type: String) -> Result<AssetReference, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_b64 = if let Some(idx) = base64_data.find(',') {
            &base64_data[idx + 1..]
        } else {
            &base64_data
        };

        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64.trim())
            .map_err(|e| format!("Failed to decode base64 image data: {}", e))?;

        import_image_bytes(&bytes, &mime_type)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn read_asset(asset_hash: String) -> Result<tauri::ipc::Response, String> {
    let bytes = crate::state::read_asset_bytes(&asset_hash)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn save_canvas(
    state: CanvasStateSchema,
    force_backup: Option<bool>,
) -> Result<CanvasSavedResponse, String> {
    let force = force_backup.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let saved_at = save_canvas_state_with_options(&state, force)?;
        Ok(CanvasSavedResponse {
            ok: true,
            saved_at,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn load_canvas() -> Result<CanvasLoadedResponse, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let state = load_canvas_state();
        Ok(CanvasLoadedResponse { state })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn sync_checklist_overlay_regions(
    app: AppHandle,
    regions: Vec<OverlayCardRegion>,
) -> Result<OkResponse, String> {
    let is_wallpaper = app
        .state::<AppState>()
        .state_machine
        .lock()
        .map(|sm| sm.current_state == DesktopCanvasState::WallpaperMode)
        .unwrap_or(false);
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_checklist_overlay_regions(&app_clone, &regions, is_wallpaper);
    });
    Ok(OkResponse { ok: true })
}

#[tauri::command]
pub async fn patch_checklist_notes(
    app: AppHandle,
    notes: Vec<TextNoteSchema>,
) -> Result<OkResponse, String> {
    let notes_for_save = notes.clone();
    tauri::async_runtime::spawn_blocking(move || persist_patch_checklists(&notes_for_save))
        .await
        .map_err(|e| format!("Task join error: {}", e))??;

    let _ = app.emit_to("main", "canvas-external-update", notes);
    Ok(OkResponse { ok: true })
}

#[tauri::command]
pub fn hide_checklist_overlay_cmd(app: AppHandle) -> Result<OkResponse, String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        hide_checklist_overlay(&app_clone);
    });
    Ok(OkResponse { ok: true })
}

#[tauri::command]
pub fn toggle_fullscreen(app: AppHandle) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window("main") {
        let is_fs = window.is_fullscreen().unwrap_or(false);
        let next_fs = !is_fs;
        let _ = window.set_fullscreen(next_fs);
        if let Ok(mut guard) = app.state::<AppState>().is_fullscreen.lock() {
            *guard = next_fs;
        }
        info!("Toggled fullscreen state to: {}", next_fs);
        Ok(next_fs)
    } else {
        Err("Main window not found".to_string())
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPngResponse {
    pub ok: bool,
    pub path: String,
}

#[tauri::command]
pub async fn export_png_image(request: tauri::ipc::Request<'_>) -> Result<ExportPngResponse, String> {
    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(val) => {
            if let Some(b64) = val.get("base64Png").or_else(|| val.get("base64_png")).and_then(|v| v.as_str()) {
                use base64::Engine;
                let clean_b64 = if let Some(idx) = b64.find(',') {
                    &b64[idx + 1..]
                } else {
                    b64
                };
                base64::engine::general_purpose::STANDARD
                    .decode(clean_b64)
                    .map_err(|e| format!("Failed to decode base64 PNG: {}", e))?
            } else {
                return Err("Missing base64Png or raw binary payload".to_string());
            }
        }
    };

    if bytes.is_empty() {
        return Err("Cannot export empty PNG".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let pictures_dir = dirs::picture_dir()
            .unwrap_or_else(|| dirs::home_dir().map(|h| h.join("Pictures")).unwrap_or_else(|| std::path::PathBuf::from(".")));
        let export_dir = pictures_dir.join("Desktop Canvas");
        std::fs::create_dir_all(&export_dir).map_err(|e| format!("Failed to create export directory: {}", e))?;

        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut file_path = export_dir.join(format!("Desktop_Canvas_{}.png", timestamp));
        let mut suffix = 1u32;
        while file_path.exists() {
            file_path = export_dir.join(format!("Desktop_Canvas_{}_{}.png", timestamp, suffix));
            suffix += 1;
        }

        std::fs::write(&file_path, &bytes).map_err(|e| format!("Failed to write PNG file: {}", e))?;
        info!("Exported PNG snapshot to: {:?}", file_path);

        Ok(ExportPngResponse {
            ok: true,
            path: file_path.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_hotkey_variants() {
        assert_eq!(normalize_hotkey("f8"), "F8");
        assert_eq!(normalize_hotkey(" ctrl + alt + d "), "Ctrl+Alt+D");
        assert_eq!(normalize_hotkey("Control+Shift+w"), "Ctrl+Shift+W");
        assert_eq!(normalize_hotkey("alt+spacebar"), "Alt+Space");
    }

    #[test]
    fn test_normalized_hotkeys_parse_as_tauri_shortcut() {
        use tauri_plugin_global_shortcut::Shortcut;
        for raw in ["F8", "ctrl + alt + d", "Ctrl+Shift+C", "Alt+F9"] {
            let norm = normalize_hotkey(raw);
            assert!(
                norm.parse::<Shortcut>().is_ok(),
                "Expected '{}' (normalized from '{}') to parse",
                norm,
                raw
            );
        }
    }
}
