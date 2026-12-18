#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopCanvasState {
    WallpaperMode,
    EditMode,
}

#[derive(Debug)]
pub struct DesktopStateMachine {
    pub current_state: DesktopCanvasState,
}

unsafe impl Send for DesktopStateMachine {}
unsafe impl Sync for DesktopStateMachine {}

impl Default for DesktopStateMachine {
    fn default() -> Self {
        Self {
            current_state: DesktopCanvasState::EditMode,
        }
    }
}

impl DesktopStateMachine {
    pub fn new() -> Self {
        Self::default()
    }

    #[allow(dead_code)]
    pub fn toggle(&mut self) -> DesktopCanvasState {
        self.current_state = match self.current_state {
            DesktopCanvasState::WallpaperMode => DesktopCanvasState::EditMode,
            DesktopCanvasState::EditMode => DesktopCanvasState::WallpaperMode,
        };
        self.current_state
    }

    #[allow(dead_code)]
    pub fn set_mode(&mut self, mode: DesktopCanvasState) {
        self.current_state = mode;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_initial_mode_is_edit() {
        let sm = DesktopStateMachine::new();
        assert_eq!(sm.current_state, DesktopCanvasState::EditMode);
    }

    #[test]
    fn test_toggle_state_machine() {
        let mut sm = DesktopStateMachine::new();
        assert_eq!(sm.toggle(), DesktopCanvasState::WallpaperMode);
        assert_eq!(sm.toggle(), DesktopCanvasState::EditMode);
    }

    #[test]
    fn test_set_mode() {
        let mut sm = DesktopStateMachine::new();
        sm.set_mode(DesktopCanvasState::WallpaperMode);
        assert_eq!(sm.current_state, DesktopCanvasState::WallpaperMode);
    }
}
