pub mod assets;
pub mod persistence;
pub mod schema;

pub use assets::{import_image_bytes, read_asset_bytes, AssetReference};
#[allow(unused_imports)]
pub use persistence::{
    load_canvas_state, load_settings, patch_checklist_notes, save_canvas_state,
    save_canvas_state_with_options, save_settings,
};
#[allow(unused_imports)]
pub use schema::{
    BackdropSchema, CanvasStateSchema, ChecklistItemSchema, OriginalWallpaper,
    SettingsPatch, SettingsSchema, TextNoteSchema,
};

use crate::desktop_integration::DesktopStateMachine;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Instant;
use tauri::menu::CheckMenuItem;
use tauri::Wry;

pub struct AppState {
    pub state_machine: Mutex<DesktopStateMachine>,
    pub is_fullscreen: Mutex<bool>,
    pub last_hotkey_toggle: Mutex<Option<Instant>>,
    pub last_tray_toggle: Mutex<Option<Instant>>,
    pub startup_warnings: Mutex<Vec<String>>,
    pub tray_autostart_item: Mutex<Option<CheckMenuItem<Wry>>>,
    pub quit_requested: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            state_machine: Mutex::new(DesktopStateMachine::new()),
            is_fullscreen: Mutex::new(true),
            last_hotkey_toggle: Mutex::new(None),
            last_tray_toggle: Mutex::new(None),
            startup_warnings: Mutex::new(Vec::new()),
            tray_autostart_item: Mutex::new(None),
            quit_requested: AtomicBool::new(false),
        }
    }
}

impl AppState {
    pub fn new() -> Self {
        Self::default()
    }
}
