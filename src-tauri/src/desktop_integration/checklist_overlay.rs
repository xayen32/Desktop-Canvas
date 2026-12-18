use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use tracing::{info, warn};

pub const CHECKLIST_OVERLAY_LABEL: &str = "desktop-checklists";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayCardRegion {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub radius: i32,
}

#[cfg(windows)]
mod win32_overlay {
    use super::OverlayCardRegion;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
    };
    use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, EnumWindows, FindWindowExW, FindWindowW, GetWindow, GetWindowLongPtrW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, KillTimer, SetTimer,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, EVENT_OBJECT_REORDER,
        EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, GWLP_WNDPROC, GWL_EXSTYLE, GW_HWNDPREV,
        HWND_BOTTOM, HWND_TOP, SC_MINIMIZE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, WINDOWPOS, WINEVENT_OUTOFCONTEXT, WM_SYSCOMMAND,
        WM_TIMER, WM_WINDOWPOSCHANGING, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    const REORDER_TIMER_ID: usize = 9001;

    static OVERLAY_HWND: AtomicIsize = AtomicIsize::new(0);
    static HOOKED_HWND: AtomicIsize = AtomicIsize::new(0);
    static ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static WIN_EVENT_HOOKS_INSTALLED: AtomicBool = AtomicBool::new(false);
    static OVERLAY_SHOULD_SHOW: AtomicBool = AtomicBool::new(false);
    static IN_Z_SYNC: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn enum_find_defview(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if FindWindowExW(hwnd, HWND::default(), w!("SHELLDLL_DefView"), PCWSTR::null())
            .map(|h| !h.is_invalid() && !h.0.is_null())
            .unwrap_or(false)
        {
            let target = &mut *(lparam.0 as *mut isize);
            *target = hwnd.0 as isize;
            return BOOL(0);
        }
        BOOL(1)
    }

    unsafe fn find_desktop_shell_hwnd() -> Option<HWND> {
        if let Ok(progman) = FindWindowW(w!("Progman"), PCWSTR::null()) {
            if !progman.is_invalid() && !progman.0.is_null() {
                if FindWindowExW(
                    progman,
                    HWND::default(),
                    w!("SHELLDLL_DefView"),
                    PCWSTR::null(),
                )
                .map(|h| !h.is_invalid() && !h.0.is_null())
                .unwrap_or(false)
                {
                    return Some(progman);
                }
            }
        }

        let mut found: isize = 0;
        let _ = EnumWindows(Some(enum_find_defview), LPARAM(&mut found as *mut isize as isize));
        if found != 0 {
            return Some(HWND(found as *mut core::ffi::c_void));
        }

        FindWindowW(w!("Progman"), PCWSTR::null())
            .ok()
            .filter(|h| !h.is_invalid() && !h.0.is_null())
    }

    unsafe fn get_insert_after_above_desktop(overlay_hwnd: HWND) -> HWND {
        let Some(shell_hwnd) = find_desktop_shell_hwnd() else {
            return HWND_BOTTOM;
        };

        let mut prev = GetWindow(shell_hwnd, GW_HWNDPREV).ok();
        while let Some(p) = prev {
            if p.is_invalid() || p.0.is_null() {
                break;
            }
            if p != overlay_hwnd {
                if (GetWindowLongPtrW(p, GWL_EXSTYLE) & (WS_EX_TOPMOST.0 as isize)) != 0 {
                    // `shell_hwnd` is already at the top of the non-topmost band (e.g. during Win+D).
                    return HWND_TOP;
                }
                return p;
            }
            prev = GetWindow(p, GW_HWNDPREV).ok();
        }
        HWND_TOP
    }

    unsafe fn is_directly_above_desktop(overlay_hwnd: HWND, shell_hwnd: HWND) -> bool {
        if IsIconic(overlay_hwnd).as_bool() || !IsWindowVisible(overlay_hwnd).as_bool() {
            return false;
        }
        match GetWindow(shell_hwnd, GW_HWNDPREV) {
            Ok(prev) => prev == overlay_hwnd,
            Err(_) => false,
        }
    }

    unsafe fn ensure_overlay_above_desktop(overlay_hwnd: HWND) {
        if !OVERLAY_SHOULD_SHOW.load(Ordering::Relaxed) {
            return;
        }
        if IN_Z_SYNC.swap(true, Ordering::SeqCst) {
            return;
        }

        if let Some(shell_hwnd) = find_desktop_shell_hwnd() {
            if !is_directly_above_desktop(overlay_hwnd, shell_hwnd) {
                if IsIconic(overlay_hwnd).as_bool() || !IsWindowVisible(overlay_hwnd).as_bool() {
                    let _ = ShowWindow(overlay_hwnd, SW_SHOWNOACTIVATE);
                }
                let insert_after = get_insert_after_above_desktop(overlay_hwnd);
                let _ = SetWindowPos(
                    overlay_hwnd,
                    insert_after,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }

        IN_Z_SYNC.store(false, Ordering::SeqCst);
    }

    unsafe extern "system" fn win_event_proc(
        _hook: HWINEVENTHOOK,
        _event: u32,
        _hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _id_event_thread: u32,
        _dwms_event_time: u32,
    ) {
        if !OVERLAY_SHOULD_SHOW.load(Ordering::Relaxed) {
            return;
        }
        let raw = OVERLAY_HWND.load(Ordering::Relaxed);
        if raw == 0 {
            return;
        }
        let overlay_hwnd = HWND(raw as *mut core::ffi::c_void);
        ensure_overlay_above_desktop(overlay_hwnd);
        // Re-check once after Explorer finishes Win+D transition animation
        let _ = SetTimer(overlay_hwnd, REORDER_TIMER_ID, 60, None);
    }

    unsafe extern "system" fn overlay_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_SYSCOMMAND && (wparam.0 & 0xFFF0) == (SC_MINIMIZE as usize) {
            return LRESULT(0);
        }
        if msg == WM_TIMER && wparam.0 == REORDER_TIMER_ID {
            let _ = KillTimer(hwnd, REORDER_TIMER_ID);
            ensure_overlay_above_desktop(hwnd);
            return LRESULT(0);
        }
        if msg == WM_WINDOWPOSCHANGING && lparam.0 != 0 && OVERLAY_SHOULD_SHOW.load(Ordering::Relaxed) {
            let winpos = &mut *(lparam.0 as *mut WINDOWPOS);
            if (winpos.flags.0 & SWP_NOZORDER.0) == 0 {
                winpos.hwndInsertAfter = get_insert_after_above_desktop(hwnd);
            }
        }
        let orig = ORIG_WNDPROC.load(Ordering::SeqCst);
        if orig != 0 {
            let proc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                std::mem::transmute(orig);
            return CallWindowProcW(Some(proc), hwnd, msg, wparam, lparam);
        }
        LRESULT(0)
    }

    pub unsafe fn configure_overlay_window(hwnd_raw: isize) {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        OVERLAY_HWND.store(hwnd_raw, Ordering::Relaxed);

        let prev_ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next_ex = (prev_ex & !(WS_EX_APPWINDOW.0 as isize)) | (WS_EX_TOOLWINDOW.0 as isize);
        if next_ex != prev_ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
        }

        let current_hooked = HOOKED_HWND.load(Ordering::SeqCst);
        if current_hooked != hwnd_raw {
            let prev_proc = SetWindowLongPtrW(
                hwnd,
                GWLP_WNDPROC,
                overlay_wnd_proc as *const () as isize,
            );
            ORIG_WNDPROC.store(prev_proc, Ordering::SeqCst);
            HOOKED_HWND.store(hwnd_raw, Ordering::SeqCst);
        }

        if !WIN_EVENT_HOOKS_INSTALLED.swap(true, Ordering::SeqCst) {
            let _ = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_MINIMIZEEND,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );

            if let Some(shell_hwnd) = find_desktop_shell_hwnd() {
                let mut explorer_pid: u32 = 0;
                GetWindowThreadProcessId(shell_hwnd, Some(&mut explorer_pid));
                if explorer_pid != 0 {
                    let _ = SetWinEventHook(
                        EVENT_OBJECT_REORDER,
                        EVENT_OBJECT_REORDER,
                        None,
                        Some(win_event_proc),
                        explorer_pid,
                        0,
                        WINEVENT_OUTOFCONTEXT,
                    );
                }
            }
        }
    }

    pub unsafe fn apply_regions_and_visibility(
        hwnd_raw: isize,
        regions: &[OverlayCardRegion],
        should_show: bool,
    ) {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        configure_overlay_window(hwnd_raw);

        if regions.is_empty() || !should_show {
            OVERLAY_SHOULD_SHOW.store(false, Ordering::SeqCst);
            let _ = KillTimer(hwnd, REORDER_TIMER_ID);
            let _ = ShowWindow(hwnd, SW_HIDE);
            let empty_rgn = CreateRectRgn(0, 0, 0, 0);
            if !empty_rgn.is_invalid() {
                if SetWindowRgn(hwnd, empty_rgn, false) == 0 {
                    let _ = DeleteObject(empty_rgn);
                }
            }
            return;
        }

        OVERLAY_SHOULD_SHOW.store(true, Ordering::SeqCst);

        let combined = CreateRectRgn(0, 0, 0, 0);
        if combined.is_invalid() {
            return;
        }

        for r in regions {
            let x1 = r.x.max(0);
            let y1 = r.y.max(0);
            let x2 = x1 + r.width.max(1) + 1;
            let y2 = y1 + r.height.max(1) + 1;
            let ell = (r.radius.max(0) * 2).min(r.width.max(2)).min(r.height.max(2));
            let card_rgn = CreateRoundRectRgn(x1, y1, x2, y2, ell, ell);
            if !card_rgn.is_invalid() {
                let _ = CombineRgn(combined, combined, card_rgn, RGN_OR);
                let _ = DeleteObject(card_rgn);
            }
        }

        // System takes ownership of `combined` after SetWindowRgn succeeds
        if SetWindowRgn(hwnd, combined, true) == 0 {
            let _ = DeleteObject(combined);
        }

        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        ensure_overlay_above_desktop(hwnd);
    }

    pub unsafe fn hide_raw(hwnd_raw: isize) {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        OVERLAY_SHOULD_SHOW.store(false, Ordering::SeqCst);
        let _ = KillTimer(hwnd, REORDER_TIMER_ID);
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

fn get_target_monitor_geometry(app: &AppHandle) -> (i32, i32, u32, u32) {
    let mon_opt = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    if let Some(mon) = mon_opt {
        let pos = mon.position();
        let size = mon.size();
        return (pos.x, pos.y, size.width.max(640), size.height.max(480));
    }

    let bounds = crate::desktop_integration::get_virtual_screen_bounds();
    (
        bounds.x,
        bounds.y,
        bounds.width.max(640) as u32,
        bounds.height.max(480) as u32,
    )
}

fn sync_overlay_geometry(app: &AppHandle, win: &WebviewWindow) {
    let (mx, my, mw, mh) = get_target_monitor_geometry(app);
    let cur_pos = win.outer_position().ok();
    let cur_size = win.outer_size().ok();
    if cur_pos.map(|p| (p.x, p.y)) != Some((mx, my)) {
        let _ = win.set_position(PhysicalPosition::new(mx, my));
    }
    if cur_size.map(|s| (s.width, s.height)) != Some((mw, mh)) {
        let _ = win.set_size(PhysicalSize::new(mw, mh));
    }
}

pub fn ensure_checklist_overlay_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window(CHECKLIST_OVERLAY_LABEL) {
        sync_overlay_geometry(app, &win);
        #[cfg(windows)]
        if let Ok(h) = win.hwnd() {
            unsafe {
                win32_overlay::configure_overlay_window(h.0 as isize);
            }
        }
        return Some(win);
    }

    warn!(
        "Checklist overlay window '{}' not found (must be pre-declared in tauri.conf.json)",
        CHECKLIST_OVERLAY_LABEL
    );
    None
}

pub fn apply_checklist_overlay_regions(
    app: &AppHandle,
    regions: &[OverlayCardRegion],
    is_wallpaper_mode: bool,
) {
    if let Some(win) = app.get_webview_window(CHECKLIST_OVERLAY_LABEL) {
        sync_overlay_geometry(app, &win);
        let should_show = is_wallpaper_mode && !regions.is_empty();
        info!(
            "Applying checklist overlay regions: count={}, wallpaper_mode={}, show={}",
            regions.len(),
            is_wallpaper_mode,
            should_show
        );

        #[cfg(windows)]
        if let Ok(h) = win.hwnd() {
            unsafe {
                win32_overlay::apply_regions_and_visibility(h.0 as isize, regions, should_show);
            }
            return;
        }

        if should_show {
            let _ = win.show();
        } else {
            let _ = win.hide();
        }
    } else {
        warn!("apply_checklist_overlay_regions: '{}' window missing", CHECKLIST_OVERLAY_LABEL);
    }
}

pub fn hide_checklist_overlay(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(CHECKLIST_OVERLAY_LABEL) {
        #[cfg(windows)]
        if let Ok(h) = win.hwnd() {
            unsafe {
                win32_overlay::hide_raw(h.0 as isize);
            }
            return;
        }
        let _ = win.hide();
    }
}
