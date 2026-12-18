import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { CanvasStateSchema, DisplayTopology, SettingsPatch, SettingsSchema, TextNoteElement } from './types/schema';

export interface OverlayCardRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

export interface SettingsResponse {
  settings: SettingsSchema;
  warnings?: string[];
}

export async function getSettings(): Promise<SettingsResponse> {
  return await invoke<SettingsResponse>('get_settings');
}

export async function updateSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  return await invoke<SettingsResponse>('update_settings', { patch });
}

export async function getStartupWarnings(): Promise<string[]> {
  return await invoke<string[]>('get_startup_warnings');
}

export async function confirmQuit(): Promise<void> {
  return await invoke<void>('confirm_quit');
}


export async function applyWallpaperSnapshot(data: string | Uint8Array): Promise<{ ok: boolean }> {
  if (typeof data === 'string') {
    return await invoke<{ ok: boolean }>('apply_wallpaper_snapshot', { base64Png: data });
  } else {
    return await invoke<{ ok: boolean }>('apply_wallpaper_snapshot', data);
  }
}

export async function restoreOriginalWallpaper(): Promise<{ ok: boolean }> {
  return await invoke<{ ok: boolean }>('restore_original_wallpaper');
}

export async function exportPngImage(data: string | Uint8Array): Promise<{ ok: boolean; path: string }> {
  if (typeof data === 'string') {
    return await invoke<{ ok: boolean; path: string }>('export_png_image', { base64Png: data });
  } else {
    return await invoke<{ ok: boolean; path: string }>('export_png_image', data);
  }
}

export async function toggleMode(target?: 'wallpaper' | 'edit' | 'auto'): Promise<{ ok: boolean; mode: string }> {
  return await invoke<{ ok: boolean; mode: string }>('toggle_mode', { target });
}

export async function getMode(): Promise<{ ok: boolean; mode: string }> {
  return await invoke<{ ok: boolean; mode: string }>('get_mode');
}

export async function toggleFullscreen(): Promise<boolean> {
  return await invoke<boolean>('toggle_fullscreen');
}

export async function getDisplayBounds(): Promise<DisplayTopology> {
  return await invoke<DisplayTopology>('get_display_bounds');
}

export async function importImage(
  base64Data: string,
  mimeType: string
): Promise<{ assetHash: string; localFilePath: string }> {
  return await invoke<{ assetHash: string; localFilePath: string }>('import_image', {
    base64Data,
    mimeType,
  });
}

export async function readAsset(assetHash: string): Promise<ArrayBuffer> {
  return await invoke<ArrayBuffer>('read_asset', { assetHash });
}

const assetImageCache = new Map<string, Promise<HTMLImageElement>>();
const assetBlobUrlCache = new Map<string, string>();

export function getAssetBlobUrl(hash: string): string | undefined {
  return assetBlobUrlCache.get(hash);
}

export async function loadAssetImage(hash: string, mimeHint?: string): Promise<HTMLImageElement> {
  const existing = assetImageCache.get(hash);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const buffer = await readAsset(hash);
      const blob = new Blob([buffer], { type: mimeHint || 'image/png' });
      const url = URL.createObjectURL(blob);
      assetBlobUrlCache.set(hash, url);
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          assetBlobUrlCache.delete(hash);
          reject(e);
        };
        img.src = url;
      });
    } catch (err) {
      assetImageCache.delete(hash);
      throw err;
    }
  })();

  assetImageCache.set(hash, promise);
  return promise;
}

export async function saveCanvas(state: CanvasStateSchema, forceBackup?: boolean): Promise<{ ok: boolean; savedAt: string }> {
  return await invoke<{ ok: boolean; savedAt: string }>('save_canvas', { state, forceBackup });
}

export async function loadCanvas(): Promise<{ state: CanvasStateSchema }> {
  return await invoke<{ state: CanvasStateSchema }>('load_canvas');
}

export async function onModeChanged(callback: (mode: string) => void): Promise<UnlistenFn> {
  return await listen<{ mode: string }>('mode-changed', (event) => {
    callback(event.payload.mode);
  });
}

export async function onDisplayBoundsChanged(callback: (bounds: DisplayTopology) => void): Promise<UnlistenFn> {
  return await listen<DisplayTopology>('display-changed', (event) => {
    callback(event.payload);
  });
}

export async function onShowWizard(callback: () => void): Promise<UnlistenFn> {
  return await listen('show-wizard', () => {
    callback();
  });
}

export async function onRequestToggleMode(callback: () => void): Promise<UnlistenFn> {
  return await listen('request-toggle-mode', () => {
    callback();
  });
}

export async function onRequestSaveBeforeQuit(callback: () => void): Promise<UnlistenFn> {
  return await listen('request-save-before-quit', () => {
    callback();
  });
}

export async function syncChecklistOverlayRegions(regions: OverlayCardRegion[]): Promise<{ ok: boolean }> {
  return await invoke<{ ok: boolean }>('sync_checklist_overlay_regions', { regions });
}

export async function patchChecklistNotes(notes: TextNoteElement[]): Promise<{ ok: boolean }> {
  return await invoke<{ ok: boolean }>('patch_checklist_notes', { notes });
}

export async function hideChecklistOverlay(): Promise<{ ok: boolean }> {
  return await invoke<{ ok: boolean }>('hide_checklist_overlay_cmd');
}

export async function onSyncChecklists(callback: () => void): Promise<UnlistenFn> {
  return await listen('sync-checklists', () => {
    callback();
  });
}

export async function onCanvasExternalUpdate(callback: (notes: TextNoteElement[]) => void): Promise<UnlistenFn> {
  return await listen<TextNoteElement[]>('canvas-external-update', (event) => {
    callback(event.payload);
  });
}
