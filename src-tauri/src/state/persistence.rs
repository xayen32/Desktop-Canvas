use super::schema::{CanvasStateSchema, SettingsSchema};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tracing::{error, info, warn};

static SETTINGS_IO_LOCK: Mutex<()> = Mutex::new(());
static CANVAS_IO_LOCK: Mutex<()> = Mutex::new(());
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Atomically writes `bytes` to `target_path` using a unique temporary file and rename,
/// retrying briefly on Windows transient sharing/permission errors.
pub(crate) fn atomic_write_bytes(target_path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = target_path
        .parent()
        .ok_or_else(|| format!("Invalid target path without parent: {:?}", target_path))?;
    let file_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_path = dir.join(format!("{}.tmp.{}.{}", file_name, std::process::id(), seq));

    fs::write(&temp_path, bytes)
        .map_err(|e| format!("Failed to write temp file {:?}: {}", temp_path, e))?;

    for attempt in 0..4 {
        match fs::rename(&temp_path, target_path) {
            Ok(()) => return Ok(()),
            Err(e) if attempt < 3 && e.kind() == std::io::ErrorKind::PermissionDenied => {
                std::thread::sleep(std::time::Duration::from_millis(15 * (attempt + 1) as u64));
            }
            Err(e) => {
                let _ = fs::remove_file(&temp_path);
                return Err(format!("Failed to rename temp file to {:?}: {}", target_path, e));
            }
        }
    }

    let _ = fs::remove_file(&temp_path);
    Err(format!("Failed to replace target file {:?}", target_path))
}

pub fn get_app_data_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("DESKTOP_CANVAS_DEV_APPDATA_OVERRIDE") {
        PathBuf::from(override_dir)
    } else if let Some(app_data) = dirs::data_dir() {
        app_data.join("DesktopCanvas")
    } else {
        PathBuf::from(".")
    }
}

pub fn get_settings_path() -> PathBuf {
    get_app_data_dir().join("settings.json")
}

#[allow(dead_code)]
pub fn get_canvas_state_path() -> PathBuf {
    get_app_data_dir().join("canvas_state.json")
}

#[allow(dead_code)]
pub fn get_backups_dir() -> PathBuf {
    get_app_data_dir().join("backups")
}

pub fn load_settings() -> SettingsSchema {
    let _guard = SETTINGS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = get_settings_path();
    if !path.exists() {
        info!("No existing settings.json found at {:?}, returning defaults", path);
        return SettingsSchema::default();
    }

    match fs::read_to_string(&path) {
        Ok(content) => match serde_json::from_str::<SettingsSchema>(&content) {
            Ok(settings) => {
                info!("Successfully loaded settings from {:?}", path);
                settings
            }
            Err(e) => {
                error!("Failed to parse settings JSON at {:?}: {}. Using defaults.", path, e);
                SettingsSchema::default()
            }
        },
        Err(e) => {
            error!("Failed to read settings file at {:?}: {}. Using defaults.", path, e);
            SettingsSchema::default()
        }
    }
}

pub fn save_settings(settings: &SettingsSchema) -> Result<(), String> {
    let _guard = SETTINGS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = get_app_data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create AppData directory {:?}: {}", dir, e))?;

    let target_path = get_settings_path();
    let json_bytes = serde_json::to_vec_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings schema: {}", e))?;

    atomic_write_bytes(&target_path, &json_bytes)?;

    info!("Successfully saved settings to {:?}", target_path);
    Ok(())
}

fn get_timestamp_string() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{}", now)
}

/// Prunes rolling backups in `backups/` directory, retaining only the `max_keep` most recent files.
pub fn prune_rolling_backups(backups_dir: &Path, max_keep: usize) {
    if let Ok(entries) = fs::read_dir(backups_dir) {
        let mut backup_files: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.starts_with("canvas_state.") && s.ends_with(".json"))
                        .unwrap_or(false)
            })
            .collect();

        backup_files.sort();

        if backup_files.len() > max_keep {
            let to_remove = backup_files.len() - max_keep;
            for file in backup_files.iter().take(to_remove) {
                if let Err(e) = fs::remove_file(file) {
                    warn!("Failed to prune old backup file {:?}: {}", file, e);
                } else {
                    info!("Pruned old backup file {:?}", file);
                }
            }
        }
    }
}

pub fn save_canvas_state_to_dir_with_options(
    dir: &Path,
    state: &CanvasStateSchema,
    force_backup: bool,
) -> Result<String, String> {
    let _guard = CANVAS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create AppData directory {:?}: {}", dir, e))?;

    let backups_dir = dir.join("backups");
    fs::create_dir_all(&backups_dir)
        .map_err(|e| format!("Failed to create backups directory {:?}: {}", backups_dir, e))?;

    let mut clean_state = state.clone();
    clean_state.sanitize();

    let json_bytes = serde_json::to_vec(&clean_state)
        .map_err(|e| format!("Failed to serialize CanvasStateSchema: {}", e))?;

    let target_path = dir.join("canvas_state.json");
    atomic_write_bytes(&target_path, &json_bytes)?;

    let should_backup = force_backup || {
        let mut newest_ts: Option<u64> = None;
        if let Ok(entries) = fs::read_dir(&backups_dir) {
            for entry in entries.filter_map(|e| e.ok()) {
                let p = entry.path();
                if let Some(file_name) = p.file_name().and_then(|n| n.to_str()) {
                    if file_name.starts_with("canvas_state.") && file_name.ends_with(".json") {
                        let parts: Vec<&str> = file_name.split('.').collect();
                        if parts.len() == 3 {
                            if let Ok(val) = parts[1].parse::<u64>() {
                                newest_ts = Some(newest_ts.map_or(val, |c| c.max(val)));
                            }
                        }
                    }
                }
            }
        }
        match newest_ts {
            None => true,
            Some(prev_ts) => {
                let now_ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                now_ts.saturating_sub(prev_ts) >= 600
            }
        }
    };

    let ts = get_timestamp_string();
    if should_backup {
        let backup_path = backups_dir.join(format!("canvas_state.{}.json", ts));
        if let Err(e) = fs::write(&backup_path, &json_bytes) {
            warn!("Failed to write rolling backup {:?}: {}", backup_path, e);
        } else {
            info!("Saved rolling backup to {:?}", backup_path);
        }
        prune_rolling_backups(&backups_dir, 10);
    }

    Ok(ts)
}

pub fn save_canvas_state_to_dir(dir: &Path, state: &CanvasStateSchema) -> Result<String, String> {
    save_canvas_state_to_dir_with_options(dir, state, false)
}

#[allow(dead_code)]
pub fn save_canvas_state(state: &CanvasStateSchema) -> Result<String, String> {
    let dir = get_app_data_dir();
    save_canvas_state_to_dir(&dir, state)
}

pub fn save_canvas_state_with_options(state: &CanvasStateSchema, force_backup: bool) -> Result<String, String> {
    let dir = get_app_data_dir();
    save_canvas_state_to_dir_with_options(&dir, state, force_backup)
}

pub fn load_canvas_state_from_dir(dir: &Path) -> CanvasStateSchema {
    let _guard = CANVAS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_canvas_state_from_dir_unlocked(dir)
}

fn load_canvas_state_from_dir_unlocked(dir: &Path) -> CanvasStateSchema {
    let path = dir.join("canvas_state.json");
    if !path.exists() {
        info!("No existing canvas_state.json found at {:?}, returning empty default", path);
        return CanvasStateSchema::default();
    }

    match fs::read_to_string(&path) {
        Ok(content) => match serde_json::from_str::<CanvasStateSchema>(&content) {
            Ok(mut state) => {
                state.sanitize();
                info!("Successfully loaded canvas state from {:?}", path);
                state
            }
            Err(e) => {
                error!("Corrupted canvas_state.json detected at {:?}: {}. Attempting self-healing recovery...", path, e);
                recover_from_backups_or_default(dir, &path)
            }
        },
        Err(e) => {
            error!("Failed to read canvas state file {:?}: {}. Recovering from backups...", path, e);
            recover_from_backups_or_default(dir, &path)
        }
    }
}

pub fn load_canvas_state() -> CanvasStateSchema {
    let dir = get_app_data_dir();
    load_canvas_state_from_dir(&dir)
}

pub fn patch_checklist_notes_in_dir(
    dir: &Path,
    updated_notes: &[super::schema::TextNoteSchema],
) -> Result<(), String> {
    let _guard = CANVAS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_canvas_state_from_dir_unlocked(dir);

    for updated in updated_notes {
        if let Some(CanvasElement::TextNote(existing)) = state
            .elements
            .iter_mut()
            .find(|el| matches!(el, CanvasElement::TextNote(n) if n.id == updated.id))
        {
            existing.checklist = updated.checklist.clone();
            existing.collapsed = updated.collapsed;
            existing.title = updated.title.clone();
            existing.content = updated.content.clone();
            existing.mode = updated.mode.clone();
        }
    }

    state.sanitize();
    let json_bytes = serde_json::to_vec(&state)
        .map_err(|e| format!("Failed to serialize patched canvas state: {}", e))?;
    fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create AppData directory {:?}: {}", dir, e))?;
    atomic_write_bytes(&dir.join("canvas_state.json"), &json_bytes)?;
    Ok(())
}

pub fn patch_checklist_notes(updated_notes: &[super::schema::TextNoteSchema]) -> Result<(), String> {
    let dir = get_app_data_dir();
    patch_checklist_notes_in_dir(&dir, updated_notes)
}

use super::schema::CanvasElement;

fn recover_from_backups_or_default(app_data_dir: &Path, corrupted_path: &Path) -> CanvasStateSchema {
    let ts = get_timestamp_string();
    let backups_dir = app_data_dir.join("backups");
    let _ = fs::create_dir_all(&backups_dir);
    let archive_path = backups_dir.join(format!("canvas_state.corrupt.{}.json", ts));
    let _ = fs::rename(corrupted_path, &archive_path);

    if let Ok(entries) = fs::read_dir(&backups_dir) {
        let mut backup_files: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| {
                            s.starts_with("canvas_state.")
                                && !s.starts_with("canvas_state.corrupt.")
                                && s.ends_with(".json")
                        })
                        .unwrap_or(false)
            })
            .collect();

        backup_files.sort_by(|a, b| b.cmp(a));

        for backup in backup_files {
            if let Ok(content) = fs::read_to_string(&backup) {
                if let Ok(mut state) = serde_json::from_str::<CanvasStateSchema>(&content) {
                    state.sanitize();
                    info!("Successfully recovered canvas state from backup {:?}", backup);
                    if let Ok(json_bytes) = serde_json::to_vec(&state) {
                        let _ = atomic_write_bytes(&app_data_dir.join("canvas_state.json"), &json_bytes);
                    }
                    return state;
                }
            }
        }
    }

    warn!("No valid rolling backups found; initializing fresh default canvas state.");
    let default_state = CanvasStateSchema::default();
    if let Ok(json_bytes) = serde_json::to_vec(&default_state) {
        let _ = atomic_write_bytes(&app_data_dir.join("canvas_state.json"), &json_bytes);
    }
    default_state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::schema::*;

    #[test]
    fn test_roundtrip_canvas_state() {
        let state = CanvasStateSchema {
            schema_version: 1,
            viewport: ViewportSchema::default(),
            backdrop: BackdropSchema::default(),
            elements: vec![
                CanvasElement::Stroke(StrokeElementSchema {
                    id: "stroke-1".into(),
                    tool: "pen".into(),
                    shape: None,
                    points: vec![
                        StrokePointSchema { x: 10.0, y: 10.0, pressure: 0.5 },
                        StrokePointSchema { x: 20.0, y: 25.0, pressure: 0.8 },
                    ],
                    color: "#5B8CFF".into(),
                    width: 4.0,
                    opacity: 1.0,
                    blend_mode: "normal".into(),
                    z_index: 1,
                }),
                CanvasElement::TextNote(TextNoteSchema {
                    id: "note-1".into(),
                    title: Some("Study Tasks".into()),
                    mode: Some("checklist".into()),
                    content: "Test note content".into(),
                    checklist: vec![
                        ChecklistItemSchema {
                            id: "chk-1".into(),
                            text: "Review physics notes".into(),
                            checked: true,
                        },
                        ChecklistItemSchema {
                            id: "chk-2".into(),
                            text: "Solve problem set".into(),
                            checked: false,
                        },
                    ],
                    collapsed: false,
                    pinned: false,
                    typography: TypographySchema {
                        font_family: "Segoe UI".into(),
                        font_size: 16.0,
                        color: "#713F12".into(),
                        font_weight: 400,
                    },
                    sticky_style: Some(StickyStyleSchema {
                        background_color: "#FEF08A".into(),
                        corner_radius: 12.0,
                    }),
                    dimensions: DimensionsSchema {
                        x: 100.0,
                        y: 100.0,
                        width: 200.0,
                        height: 150.0,
                    },
                    z_index: 2,
                }),
            ],
        };

        let json = serde_json::to_string_pretty(&state).expect("Serialization failed");
        let deserialized: CanvasStateSchema = serde_json::from_str(&json).expect("Deserialization failed");

        assert_eq!(state, deserialized);
        assert_eq!(deserialized.elements.len(), 2);
    }

    #[test]
    fn test_rolling_backups_pruning_to_five() {
        let temp_dir = std::env::temp_dir().join(format!("dc_test_prune_{}", std::process::id()));
        let backups_dir = temp_dir.join("backups");
        let _ = fs::create_dir_all(&backups_dir);

        for i in 1..=8 {
            let p = backups_dir.join(format!("canvas_state.1000000{}.json", i));
            let _ = fs::write(&p, b"{}");
        }

        prune_rolling_backups(&backups_dir, 5);

        let remaining: Vec<_> = fs::read_dir(&backups_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();

        assert_eq!(remaining.len(), 5);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_corrupted_json_falls_back_to_backup() {
        let temp_dir = std::env::temp_dir().join(format!("dc_test_recover_{}", std::process::id()));
        let backups_dir = temp_dir.join("backups");
        let _ = fs::create_dir_all(&backups_dir);

        let valid_state = CanvasStateSchema {
            schema_version: 1,
            viewport: ViewportSchema::default(),
            backdrop: BackdropSchema::default(),
            elements: vec![],
        };
        let valid_json = serde_json::to_string(&valid_state).unwrap();
        let backup_path = backups_dir.join("canvas_state.100.json");
        fs::write(&backup_path, &valid_json).unwrap();

        let main_path = temp_dir.join("canvas_state.json");
        fs::write(&main_path, b"{ invalid json content !!!").unwrap();

        let loaded = load_canvas_state_from_dir(&temp_dir);
        assert_eq!(loaded.schema_version, 1);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_settings_defaults_with_missing_new_fields() {
        let legacy_json = r##"{
            "schemaVersion": 1,
            "theme": "dark",
            "geometryMode": "continuous",
            "backdrop": {
                "type": "solid",
                "solid": {
                    "color": "#1E1F22"
                }
            },
            "autostart": false,
            "firstRunCompleted": true
        }"##;

        let settings: SettingsSchema = serde_json::from_str(legacy_json)
            .expect("Should deserialize legacy settings without new fields");

        assert_eq!(settings.schema_version, 1);
        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.geometry_mode, "continuous");
        assert_eq!(settings.autostart, false);
        assert_eq!(settings.first_run_completed, true);

        // Assert defaults for newly added fields
        assert_eq!(settings.hotkey, "F8");
        assert_eq!(settings.hotkey_secondary, Some("Ctrl+Alt+D".to_string()));
        assert_eq!(settings.original_wallpaper, None);
        assert_eq!(settings.pen.color, "#F5F5F7");
        assert_eq!(settings.pen.width, 4.0);
        assert_eq!(settings.pen.opacity, 1.0);
        assert_eq!(settings.highlighter.color, "#FFE600");
        assert_eq!(settings.highlighter.width, 24.0);
        assert_eq!(settings.highlighter.opacity, 0.4);
        assert_eq!(settings.eraser_width, 24.0);
        assert_eq!(settings.hud_position, None);
        assert_eq!(settings.last_tool, "pen");
    }

    #[test]
    fn test_settings_migration_from_old_json_with_data_url() {
        let sample_data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        let legacy_json = format!(
            r#"{{
                "schemaVersion": 1,
                "theme": "light",
                "geometryMode": "continuous",
                "backdrop": {{
                    "type": "image",
                    "image": {{
                        "dataUrl": "{sample_data_url}",
                        "fitMode": "cover"
                    }}
                }},
                "autostart": true,
                "firstRunCompleted": true
            }}"#
        );

        let mut settings: SettingsSchema = serde_json::from_str(&legacy_json)
            .expect("Should deserialize settings containing legacy backdrop dataUrl");

        assert_eq!(settings.theme, "light");
        let image = settings.backdrop.image.as_ref().expect("Backdrop image should be present");
        assert_eq!(image.data_url.as_deref(), Some(sample_data_url));
        assert_eq!(image.fit_mode.as_deref(), Some("cover"));
        assert!(image.asset_hash.is_none());
        assert!(image.local_file_path.is_none());

        // Simulate migration (as performed when UI detects dataUrl and imports image asset)
        let asset_ref = crate::state::assets::import_image_bytes(b"MOCK_PNG_IMAGE_BYTES", "image/png")
            .expect("Asset import failed");

        let patch = SettingsPatch {
            theme: None,
            geometry_mode: None,
            backdrop: Some(BackdropSchema {
                backdrop_type: "image".into(),
                solid: None,
                gradient: None,
                image: Some(ImageBackdropConfig {
                    asset_hash: Some(asset_ref.asset_hash.clone()),
                    local_file_path: Some(asset_ref.local_file_path.clone()),
                    data_url: None, // dataUrl cleaned up after import
                    fit_mode: Some("cover".into()),
                }),
                overlay: None,
            }),
            autostart: None,
            hotkey: None,
            hotkey_secondary: None,
            first_run_completed: None,
            original_wallpaper: None,
            pen: None,
            highlighter: None,
            eraser_width: None,
            eraser_mode: None,
            last_shape: None,
            palm_rejection: None,
            hud_position: None,
            last_tool: None,
        };

        settings.apply_patch(patch);

        let migrated_image = settings.backdrop.image.as_ref().unwrap();
        assert_eq!(migrated_image.asset_hash.as_deref(), Some(asset_ref.asset_hash.as_str()));
        assert_eq!(migrated_image.local_file_path.as_deref(), Some(asset_ref.local_file_path.as_str()));
        assert!(migrated_image.data_url.is_none());
        assert_eq!(migrated_image.fit_mode.as_deref(), Some("cover"));
    }

    #[test]
    fn test_canvas_state_sanitize_clamps_invalid_numbers() {
        let mut state = CanvasStateSchema {
            schema_version: 1,
            viewport: ViewportSchema {
                zoom: f64::NAN,
                pan_x: f64::INFINITY,
                pan_y: -f64::INFINITY,
                virtual_bounds: VirtualBoundsSchema { width: 0, height: -5 },
            },
            backdrop: BackdropSchema::default(),
            elements: vec![
                CanvasElement::Stroke(StrokeElementSchema {
                    id: "s1".into(),
                    tool: "pen".into(),
                    shape: Some("arrow".into()),
                    points: vec![
                        StrokePointSchema { x: 10.0, y: 20.0, pressure: 2.5 },
                        StrokePointSchema { x: f64::NAN, y: 30.0, pressure: 0.5 },
                    ],
                    color: "#FFFFFF".into(),
                    width: 200.0,
                    opacity: -1.0,
                    blend_mode: "normal".into(),
                    z_index: 1,
                }),
                CanvasElement::TextNote(TextNoteSchema {
                    id: "n1".into(),
                    title: None,
                    mode: Some("invalid-mode".into()),
                    content: "Hello".into(),
                    checklist: vec![],
                    collapsed: false,
                    pinned: false,
                    typography: TypographySchema {
                        font_family: "Segoe UI".into(),
                        font_size: 2.0,
                        color: "#FFFFFF".into(),
                        font_weight: 400,
                    },
                    sticky_style: None,
                    dimensions: DimensionsSchema {
                        x: f64::NAN,
                        y: 50.0,
                        width: 10.0,
                        height: 5.0,
                    },
                    z_index: 2,
                }),
            ],
        };

        state.sanitize();
        assert_eq!(state.viewport.zoom, 1.0);
        assert_eq!(state.viewport.pan_x, 0.0);
        assert_eq!(state.viewport.virtual_bounds.width, 1);
        assert_eq!(state.elements.len(), 2);
        if let CanvasElement::Stroke(ref s) = state.elements[0] {
            assert_eq!(s.points.len(), 1);
            assert_eq!(s.points[0].pressure, 1.0);
            assert_eq!(s.width, 64.0);
            assert_eq!(s.opacity, 0.05);
        } else {
            panic!("Expected stroke element");
        }
        if let CanvasElement::TextNote(ref n) = state.elements[1] {
            assert_eq!(n.dimensions.x, 100.0);
            assert_eq!(n.dimensions.width, 80.0);
            assert_eq!(n.dimensions.height, 60.0);
            assert_eq!(n.typography.font_size, 8.0);
        } else {
            panic!("Expected text note element");
        }
    }

    #[test]
    fn test_patch_checklist_notes_preserves_other_elements() {
        let temp_dir = std::env::temp_dir().join(format!("dc_test_patch_chk_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let initial = CanvasStateSchema {
            schema_version: 1,
            viewport: ViewportSchema::default(),
            backdrop: BackdropSchema::default(),
            elements: vec![
                CanvasElement::Stroke(StrokeElementSchema {
                    id: "stroke-keep".into(),
                    tool: "pen".into(),
                    shape: None,
                    points: vec![StrokePointSchema { x: 1.0, y: 2.0, pressure: 0.5 }],
                    color: "#FFFFFF".into(),
                    width: 4.0,
                    opacity: 1.0,
                    blend_mode: "normal".into(),
                    z_index: 1,
                }),
                CanvasElement::TextNote(TextNoteSchema {
                    id: "chk-note".into(),
                    title: Some("Study".into()),
                    mode: Some("checklist".into()),
                    content: "".into(),
                    checklist: vec![ChecklistItemSchema {
                        id: "c1".into(),
                        text: "GOC".into(),
                        checked: false,
                    }],
                    collapsed: false,
                    pinned: false,
                    typography: TypographySchema {
                        font_family: "Segoe UI".into(),
                        font_size: 14.0,
                        color: "#F3F4F6".into(),
                        font_weight: 400,
                    },
                    sticky_style: None,
                    dimensions: DimensionsSchema { x: 50.0, y: 50.0, width: 240.0, height: 180.0 },
                    z_index: 2,
                }),
            ],
        };
        save_canvas_state_to_dir(&temp_dir, &initial).unwrap();

        let patched_note = TextNoteSchema {
            id: "chk-note".into(),
            title: Some("Study".into()),
            mode: Some("checklist".into()),
            content: "".into(),
            checklist: vec![ChecklistItemSchema {
                id: "c1".into(),
                text: "GOC".into(),
                checked: true,
            }],
            collapsed: true,
            pinned: false,
            typography: TypographySchema {
                font_family: "Segoe UI".into(),
                font_size: 14.0,
                color: "#F3F4F6".into(),
                font_weight: 400,
            },
            sticky_style: None,
            dimensions: DimensionsSchema { x: 50.0, y: 50.0, width: 240.0, height: 180.0 },
            z_index: 2,
        };
        patch_checklist_notes_in_dir(&temp_dir, &[patched_note]).unwrap();

        let reloaded = load_canvas_state_from_dir(&temp_dir);
        assert_eq!(reloaded.elements.len(), 2);
        assert!(matches!(reloaded.elements[0], CanvasElement::Stroke(_)));
        if let CanvasElement::TextNote(ref n) = reloaded.elements[1] {
            assert!(n.checklist[0].checked);
            assert!(n.collapsed);
        } else {
            panic!("Expected updated checklist note");
        }
        let _ = fs::remove_dir_all(&temp_dir);
    }
}
