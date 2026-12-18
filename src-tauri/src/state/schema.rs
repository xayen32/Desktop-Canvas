use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GradientStop {
    pub offset: f64,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GradientConfig {
    pub kind: String, // "linear" | "radial"
    pub angle_degrees: f64,
    pub stops: Vec<GradientStop>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SolidConfig {
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageBackdropConfig {
    pub asset_hash: Option<String>,
    pub local_file_path: Option<String>,
    pub data_url: Option<String>,
    pub fit_mode: Option<String>, // "cover" | "contain" | "tile" | "center"
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverlayConfig {
    pub kind: String, // "grid" | "dots" | "none"
    pub spacing: f64,
    pub opacity: f64,
    #[serde(default)]
    pub snap_to_grid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackdropSchema {
    #[serde(rename = "type")]
    pub backdrop_type: String, // "solid" | "gradient" | "image"
    pub solid: Option<SolidConfig>,
    pub gradient: Option<GradientConfig>,
    pub image: Option<ImageBackdropConfig>,
    pub overlay: Option<OverlayConfig>,
}

impl Default for BackdropSchema {
    fn default() -> Self {
        Self {
            backdrop_type: "gradient".into(),
            solid: Some(SolidConfig {
                color: "#1E1F22".into(),
            }),
            gradient: Some(GradientConfig {
                kind: "linear".into(),
                angle_degrees: 135.0,
                stops: vec![
                    GradientStop {
                        offset: 0.0,
                        color: "#18191C".into(),
                    },
                    GradientStop {
                        offset: 1.0,
                        color: "#282A2E".into(),
                    },
                ],
            }),
            image: None,
            overlay: Some(OverlayConfig {
                kind: "none".into(),
                spacing: 32.0,
                opacity: 0.15,
                snap_to_grid: false,
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OriginalWallpaper {
    pub path: String,
    pub style: String,
    pub tile: String,
}

fn default_hotkey() -> String {
    "F8".into()
}

fn default_hotkey_secondary() -> Option<String> {
    Some("Ctrl+Alt+D".into())
}

fn default_eraser_width() -> f64 {
    24.0
}

fn default_eraser_mode() -> String {
    "partial".into()
}

fn default_last_tool() -> String {
    "pen".into()
}

fn default_last_shape() -> String {
    "arrow".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PenPreferences {
    pub color: String,
    pub width: f64,
    pub opacity: f64,
}

impl Default for PenPreferences {
    fn default() -> Self {
        Self {
            color: "#F5F5F7".into(),
            width: 4.0,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HighlighterPreferences {
    pub color: String,
    pub width: f64,
    pub opacity: f64,
}

impl Default for HighlighterPreferences {
    fn default() -> Self {
        Self {
            color: "#FFE600".into(),
            width: 24.0,
            opacity: 0.4,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HudPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSchema {
    pub schema_version: u32,
    pub theme: String, // "dark" | "light" | "auto"
    pub geometry_mode: String, // "continuous" | "per-monitor"
    pub backdrop: BackdropSchema,
    pub autostart: bool,
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default = "default_hotkey_secondary")]
    pub hotkey_secondary: Option<String>,
    pub first_run_completed: bool,
    #[serde(default)]
    pub original_wallpaper: Option<OriginalWallpaper>,
    #[serde(default)]
    pub pen: PenPreferences,
    #[serde(default)]
    pub highlighter: HighlighterPreferences,
    #[serde(default = "default_eraser_width")]
    pub eraser_width: f64,
    #[serde(default = "default_eraser_mode")]
    pub eraser_mode: String, // "partial" | "stroke"
    #[serde(default = "default_last_shape")]
    pub last_shape: String, // "line" | "arrow" | "rect" | "ellipse"
    #[serde(default)]
    pub palm_rejection: bool,
    #[serde(default)]
    pub hud_position: Option<HudPosition>,
    #[serde(default = "default_last_tool")]
    pub last_tool: String,
}

impl Default for SettingsSchema {
    fn default() -> Self {
        Self {
            schema_version: 1,
            theme: "dark".into(),
            geometry_mode: "continuous".into(),
            backdrop: BackdropSchema::default(),
            autostart: false,
            hotkey: "F8".into(),
            hotkey_secondary: Some("Ctrl+Alt+D".into()),
            first_run_completed: false,
            original_wallpaper: None,
            pen: PenPreferences::default(),
            highlighter: HighlighterPreferences::default(),
            eraser_width: 24.0,
            eraser_mode: "partial".into(),
            last_shape: "arrow".into(),
            palm_rejection: false,
            hud_position: None,
            last_tool: "pen".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub theme: Option<String>,
    pub geometry_mode: Option<String>,
    pub backdrop: Option<BackdropSchema>,
    pub autostart: Option<bool>,
    pub hotkey: Option<String>,
    pub hotkey_secondary: Option<String>,
    pub first_run_completed: Option<bool>,
    pub original_wallpaper: Option<Option<OriginalWallpaper>>,
    pub pen: Option<PenPreferences>,
    pub highlighter: Option<HighlighterPreferences>,
    pub eraser_width: Option<f64>,
    pub eraser_mode: Option<String>,
    pub last_shape: Option<String>,
    pub palm_rejection: Option<bool>,
    pub hud_position: Option<Option<HudPosition>>,
    pub last_tool: Option<String>,
}

impl SettingsSchema {
    pub fn apply_patch(&mut self, patch: SettingsPatch) {
        if let Some(t) = patch.theme {
            self.theme = t;
        }
        if let Some(g) = patch.geometry_mode {
            self.geometry_mode = g;
        }
        if let Some(b) = patch.backdrop {
            self.backdrop = b;
        }
        if let Some(a) = patch.autostart {
            self.autostart = a;
        }
        if let Some(h) = patch.hotkey {
            let trimmed = h.trim();
            if !trimmed.is_empty() {
                self.hotkey = trimmed.to_string();
            }
        }
        if let Some(h2) = patch.hotkey_secondary {
            let trimmed = h2.trim();
            self.hotkey_secondary = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        if let Some(f) = patch.first_run_completed {
            self.first_run_completed = f;
        }
        if let Some(ow) = patch.original_wallpaper {
            self.original_wallpaper = ow;
        }
        if let Some(p) = patch.pen {
            self.pen = p;
        }
        if let Some(hl) = patch.highlighter {
            self.highlighter = hl;
        }
        if let Some(ew) = patch.eraser_width {
            if ew.is_finite() {
                self.eraser_width = ew.clamp(1.0, 64.0);
            }
        }
        if let Some(em) = patch.eraser_mode {
            if em == "partial" || em == "stroke" {
                self.eraser_mode = em;
            }
        }
        if let Some(ls) = patch.last_shape {
            if matches!(ls.as_str(), "line" | "arrow" | "rect" | "ellipse") {
                self.last_shape = ls;
            }
        }
        if let Some(pr) = patch.palm_rejection {
            self.palm_rejection = pr;
        }
        if let Some(hp) = patch.hud_position {
            self.hud_position = hp;
        }
        if let Some(lt) = patch.last_tool {
            self.last_tool = lt;
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoundsSchema {
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ViewportSchema {
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub virtual_bounds: VirtualBoundsSchema,
}

impl Default for ViewportSchema {
    fn default() -> Self {
        Self {
            zoom: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            virtual_bounds: VirtualBoundsSchema {
                width: 1920,
                height: 1080,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrokePointSchema {
    pub x: f64,
    pub y: f64,
    #[serde(default = "default_pressure")]
    pub pressure: f64,
}

fn default_pressure() -> f64 {
    0.5
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrokeElementSchema {
    pub id: String,
    pub tool: String, // "pen" | "highlighter" | "eraser" | "shape"
    #[serde(default)]
    pub shape: Option<String>, // "line" | "arrow" | "rect" | "ellipse"
    pub points: Vec<StrokePointSchema>,
    pub color: String,
    pub width: f64,
    pub opacity: f64,
    #[serde(default = "default_blend_mode")]
    pub blend_mode: String, // "normal" | "multiply"
    pub z_index: i32,
}

fn default_blend_mode() -> String {
    "normal".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasTransformSchema {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageElementSchema {
    pub id: String,
    pub asset_hash: String,
    pub local_file_path: String,
    pub transform: CanvasTransformSchema,
    pub z_index: i32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub above_ink: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TypographySchema {
    #[serde(default = "default_font_family")]
    pub font_family: String,
    pub font_size: f64,
    pub color: String,
    #[serde(default = "default_font_weight")]
    pub font_weight: u32,
}

fn default_font_family() -> String {
    "Segoe UI".into()
}

fn default_font_weight() -> u32 {
    400
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StickyStyleSchema {
    pub background_color: String,
    pub corner_radius: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DimensionsSchema {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChecklistItemSchema {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub checked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextNoteSchema {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub mode: Option<String>, // "text" | "checklist"
    pub content: String,
    #[serde(default)]
    pub checklist: Vec<ChecklistItemSchema>,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub pinned: bool,
    pub typography: TypographySchema,
    pub sticky_style: Option<StickyStyleSchema>,
    pub dimensions: DimensionsSchema,
    pub z_index: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum CanvasElement {
    #[serde(rename = "stroke")]
    Stroke(StrokeElementSchema),
    #[serde(rename = "image")]
    Image(ImageElementSchema),
    #[serde(rename = "textNote")]
    TextNote(TextNoteSchema),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasStateSchema {
    pub schema_version: u32,
    pub viewport: ViewportSchema,
    pub backdrop: BackdropSchema,
    pub elements: Vec<CanvasElement>,
}

impl Default for CanvasStateSchema {
    fn default() -> Self {
        Self {
            schema_version: 1,
            viewport: ViewportSchema::default(),
            backdrop: BackdropSchema::default(),
            elements: Vec::new(),
        }
    }
}

fn sanitize_f64(val: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

impl CanvasStateSchema {
    /// Ensures all numeric geometry values are finite and within safe rendering bounds.
    pub fn sanitize(&mut self) {
        self.viewport.zoom = sanitize_f64(self.viewport.zoom, 1.0).clamp(0.1, 8.0);
        self.viewport.pan_x = sanitize_f64(self.viewport.pan_x, 0.0);
        self.viewport.pan_y = sanitize_f64(self.viewport.pan_y, 0.0);
        self.viewport.virtual_bounds.width = self.viewport.virtual_bounds.width.max(1);
        self.viewport.virtual_bounds.height = self.viewport.virtual_bounds.height.max(1);

        let mut sanitized = Vec::with_capacity(self.elements.len());
        for mut el in std::mem::take(&mut self.elements) {
            match &mut el {
                CanvasElement::Stroke(s) => {
                    s.width = sanitize_f64(s.width, 4.0).clamp(1.0, 64.0);
                    s.opacity = sanitize_f64(s.opacity, 1.0).clamp(0.05, 1.0);
                    if let Some(ref shape) = s.shape {
                        if !matches!(shape.as_str(), "line" | "arrow" | "rect" | "ellipse") {
                            s.shape = None;
                        }
                    }
                    s.points.retain(|p| p.x.is_finite() && p.y.is_finite());
                    for p in &mut s.points {
                        p.pressure = sanitize_f64(p.pressure, 0.5).clamp(0.0, 1.0);
                    }
                    if !s.points.is_empty() {
                        sanitized.push(el);
                    }
                }
                CanvasElement::Image(img) => {
                    img.transform.x = sanitize_f64(img.transform.x, 0.0);
                    img.transform.y = sanitize_f64(img.transform.y, 0.0);
                    img.transform.width = sanitize_f64(img.transform.width, 100.0).max(1.0);
                    img.transform.height = sanitize_f64(img.transform.height, 100.0).max(1.0);
                    img.transform.rotation = sanitize_f64(img.transform.rotation, 0.0);
                    sanitized.push(el);
                }
                CanvasElement::TextNote(note) => {
                    note.dimensions.x = sanitize_f64(note.dimensions.x, 100.0);
                    note.dimensions.y = sanitize_f64(note.dimensions.y, 100.0);
                    note.dimensions.width = sanitize_f64(note.dimensions.width, 240.0).max(80.0);
                    note.dimensions.height = sanitize_f64(note.dimensions.height, 180.0).max(60.0);
                    note.typography.font_size = sanitize_f64(note.typography.font_size, 16.0).clamp(8.0, 128.0);
                    if let Some(ref m) = note.mode {
                        if m != "text" && m != "checklist" {
                            note.mode = Some("text".into());
                        }
                    }
                    if let Some(ref mut style) = note.sticky_style {
                        style.corner_radius = sanitize_f64(style.corner_radius, 10.0).clamp(0.0, 32.0);
                    }
                    sanitized.push(el);
                }
            }
        }
        self.elements = sanitized;
    }
}
