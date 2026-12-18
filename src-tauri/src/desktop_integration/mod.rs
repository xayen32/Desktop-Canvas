pub mod autostart;
pub mod checklist_overlay;
pub mod display;
pub mod lifecycle;
pub mod state_machine;

pub use autostart::{check_and_migrate_autostart, is_autostart_enabled, set_autostart_enabled};
pub use checklist_overlay::{
    apply_checklist_overlay_regions, ensure_checklist_overlay_window, hide_checklist_overlay,
    OverlayCardRegion, CHECKLIST_OVERLAY_LABEL,
};
pub use display::{get_display_topology, get_virtual_screen_bounds, DisplayTopology, VirtualScreenRect};
pub use lifecycle::trim_working_set_memory;
pub use state_machine::{DesktopCanvasState, DesktopStateMachine};
