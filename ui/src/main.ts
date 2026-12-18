import { BackdropRenderer } from './canvas/backdrop';
import { InkingEngine } from './canvas/ink-engine';
import { MediaManager } from './canvas/media-manager';
import { SceneGraphManager } from './canvas/scene-graph';
import { ShapeKind, StrokeElement, ToolType } from './canvas/stroke';
import { FloatingTextNotesManager, parseChecklistLines } from './canvas/text-notes';
import { TransformGizmo } from './canvas/transform-gizmo';
import { FloatingToolbarHUD, HIGHLIGHTER_PRESET_COLORS, PEN_PRESET_COLORS } from './hud/toolbar';
import {
  applyWallpaperSnapshot,
  confirmQuit,
  exportPngImage,
  getDisplayBounds,
  getMode,
  getSettings,
  getStartupWarnings,
  importImage,
  loadAssetImage,
  onDisplayBoundsChanged,
  onCanvasExternalUpdate,
  onModeChanged,
  onRequestSaveBeforeQuit,
  onRequestToggleMode,
  onShowWizard,
  toggleFullscreen,
  toggleMode,
  updateSettings,
} from './ipc-client';
import { listen } from '@tauri-apps/api/event';
import { showToast } from './hud/toast';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';
import { BackdropSchema, DisplayTopology, ImageElement, SettingsSchema, TextNoteElement } from './types/schema';
import { SetupWizard } from './wizard/setup-wizard';

type InternalClipboard =
  | { kind: 'strokes'; strokes: StrokeElement[] }
  | { kind: 'image'; image: ImageElement }
  | { kind: 'note'; note: TextNoteElement };

async function initApp() {
  const appEl = document.getElementById('app') as HTMLElement;
  const backdropCanvas = document.getElementById('backdropCanvas') as HTMLCanvasElement;
  const inkCanvas = document.getElementById('inkCanvas') as HTMLCanvasElement;
  const notesLayer = document.getElementById('notesLayer') as HTMLElement;
  const gizmoLayer = document.getElementById('gizmoLayer') as HTMLElement;
  const hudContainer = document.getElementById('hudContainer') as HTMLElement;
  const topBarControls = document.getElementById('topBarControls') as HTMLElement;
  const wizardContainer = document.getElementById('wizardContainer') as HTMLElement;
  const ctxMenuAnchor = document.getElementById('ctxMenuAnchor') as HTMLElement;
  const canvasContextMenu = document.getElementById('canvasContextMenu') as HTMLElement;
  const modeIndicator = document.getElementById('modeIndicator') as HTMLElement;
  const modeDot = document.getElementById('modeDot') as HTMLElement;
  const modeText = document.getElementById('modeText') as HTMLElement;

  let currentMode: 'wallpaper' | 'edit' = 'wallpaper';
  let settings: SettingsSchema;
  let internalClipboard: InternalClipboard | null = null;
  let pasteOffsetCount = 0;
  let activeWizard: SetupWizard | null = null;

  const defaultBackdrop: BackdropSchema = {
    type: 'gradient',
    gradient: {
      kind: 'linear',
      angleDegrees: 135,
      stops: [
        { offset: 0, color: '#18191C' },
        { offset: 1, color: '#282A2E' },
      ],
    },
    overlay: {
      kind: 'none',
      spacing: 32,
      opacity: 0.15,
      snapToGrid: false,
    },
  };

  try {
    const res = await getSettings();
    settings = res.settings;
  } catch (err) {
    console.warn('Could not fetch settings via Tauri IPC. Using defaults.', err);
    settings = {
      schemaVersion: 1,
      theme: 'dark',
      geometryMode: 'continuous',
      backdrop: defaultBackdrop,
      autostart: false,
      hotkey: 'F8',
      hotkeySecondary: 'Ctrl+Alt+D',
      firstRunCompleted: false,
      pen: { color: '#F5F5F7', width: 4, opacity: 1.0 },
      highlighter: { color: '#FFE600', width: 24, opacity: 0.4 },
      eraserWidth: 24,
      eraserMode: 'partial',
      lastShape: 'arrow',
      palmRejection: false,
      hudPosition: null,
      lastTool: 'pen',
    };
  }

  if (settings.backdrop?.type === 'image' && settings.backdrop.image) {
    if (settings.backdrop.image.dataUrl && !settings.backdrop.image.assetHash) {
      try {
        const res = await importImage(settings.backdrop.image.dataUrl, 'image/png');
        settings.backdrop.image.assetHash = res.assetHash;
        settings.backdrop.image.localFilePath = res.localFilePath;
        delete settings.backdrop.image.dataUrl;
        await updateSettings({ backdrop: settings.backdrop });
      } catch (e) {
        console.warn('Failed to migrate backdrop dataUrl:', e);
      }
    }
    if (settings.backdrop.image.assetHash) {
      try {
        await loadAssetImage(settings.backdrop.image.assetHash);
      } catch (e) {
        console.warn('Failed to pre-load backdrop asset image:', e);
      }
    }
  }

  const applyTheme = (theme: 'dark' | 'light' | 'auto') => {
    if (theme === 'auto') {
      const isLight = window.matchMedia('(prefers-color-scheme: light)').matches;
      document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  };
  applyTheme(settings.theme);

  const themeMediaQuery = window.matchMedia('(prefers-color-scheme: light)');
  themeMediaQuery.addEventListener('change', () => {
    if (settings.theme === 'auto') {
      applyTheme('auto');
    }
  });

  const backdropRenderer = new BackdropRenderer(backdropCanvas, settings.backdrop || defaultBackdrop);
  const getSnapSpacing = () => backdropRenderer.getSnapSpacing();
  const gizmo = new TransformGizmo(gizmoLayer, getSnapSpacing);

  let sceneGraph: SceneGraphManager;
  let toolbarHUD: FloatingToolbarHUD;

  const syncUndoRedoUI = () => {
    if (sceneGraph && toolbarHUD) {
      toolbarHUD.updateUndoRedoState(sceneGraph.canUndo(), sceneGraph.canRedo());
    }
  };

  const inkEngine = new InkingEngine({
    canvas: inkCanvas,
    getSnapSpacing,
    onStrokeChange: () => {
      if (gizmo.isAttached() && !inkEngine.hasSelection() && !mediaManager.hasSelection()) {
        gizmo.detach();
      }
      sceneGraph?.markDirty();
      syncUndoRedoUI();
    },
  });

  inkEngine.setPreferences({
    pen: settings.pen,
    highlighter: settings.highlighter,
    eraserWidth: settings.eraserWidth,
    eraserMode: settings.eraserMode || 'partial',
    lastShape: (settings.lastShape as ShapeKind) || 'arrow',
    palmRejection: !!settings.palmRejection,
  });

  let prefsSaveTimer: number | null = null;
  const persistPreferencesNow = async () => {
    if (prefsSaveTimer !== null) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
    }
    try {
      await updateSettings({
        pen: inkEngine.getPenPreferences(),
        highlighter: inkEngine.getHighlighterPreferences(),
        eraserWidth: inkEngine.getEraserWidth(),
        eraserMode: inkEngine.getEraserMode(),
        lastShape: inkEngine.getShapeKind(),
        palmRejection: inkEngine.getPalmRejection(),
        hudPosition: toolbarHUD?.getPosition(),
        lastTool: toolbarHUD?.getActiveTool(),
      });
    } catch (err) {
      console.warn('Failed to save preferences:', err);
    }
  };

  const scheduleSavePreferences = () => {
    if (prefsSaveTimer !== null) clearTimeout(prefsSaveTimer);
    prefsSaveTimer = window.setTimeout(() => {
      prefsSaveTimer = null;
      void persistPreferencesNow();
    }, 800);
  };

  const mediaManager = new MediaManager({
    container: appEl,
    gizmo,
    onChange: () => {
      sceneGraph?.markDirty();
      syncUndoRedoUI();
    },
  });

  const textNotesManager = new FloatingTextNotesManager({
    container: notesLayer,
    getSnapSpacing,
    onChange: () => {
      sceneGraph?.markDirty();
      syncUndoRedoUI();
    },
    onSelectNote: (noteId) => {
      if (noteId) {
        mediaManager.deselect();
        inkEngine.clearSelection();
        gizmo.detach();
      }
    },
  });

  sceneGraph = new SceneGraphManager({
    backdropRenderer,
    inkEngine,
    mediaManager,
    textNotesManager,
    defaultBackdrop: settings.backdrop || defaultBackdrop,
  });

  await sceneGraph.loadInitialState();

  const getDefaultNoteSurface = (): { backgroundColor: string; textColor: string } => {
    return backdropRenderer.isLightBackdrop()
      ? { backgroundColor: '#FFFFFF', textColor: '#1F2328' }
      : { backgroundColor: '#23252C', textColor: '#F3F4F6' };
  };

  const computeRenderPlacementAndTarget = async () => {
    let topology: DisplayTopology | null = null;
    try {
      topology = await getDisplayBounds();
    } catch (e) {
      console.warn('Topology fetch fallback:', e);
    }

    let mon: Awaited<ReturnType<typeof currentMonitor>> = null;
    try {
      mon = await currentMonitor();
    } catch (e) {
      console.warn('currentMonitor fetch fallback:', e);
    }

    let placement = {
      offsetX: 0,
      offsetY: 0,
      scale: window.devicePixelRatio || 1,
    };

    if (mon && topology) {
      let winX = mon.position.x;
      let winY = mon.position.y;
      try {
        const appWin = getCurrentWindow();
        const isFs = await appWin.isFullscreen();
        if (!isFs) {
          const innerPos = await appWin.innerPosition();
          winX = innerPos.x;
          winY = innerPos.y;
        }
      } catch {}

      placement = {
        offsetX: winX - topology.virtualX,
        offsetY: winY - topology.virtualY,
        scale: mon.scaleFactor,
      };
    }

    const targetW = topology?.virtualWidth || Math.round(window.innerWidth * (window.devicePixelRatio || 1));
    const targetH = topology?.virtualHeight || Math.round(window.innerHeight * (window.devicePixelRatio || 1));
    return { topology, placement, targetW, targetH };
  };

  const exportCanvasPng = async () => {
    try {
      textNotesManager.blurActiveNote();
      const { topology, placement, targetW, targetH } = await computeRenderPlacementAndTarget();
      const exportCanvas = sceneGraph.renderCompositeToCanvas(targetW, targetH, placement, topology);
      if (!exportCanvas) {
        showToast('Failed to create canvas snapshot', 'error');
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) => exportCanvas.toBlob(resolve, 'image/png'));
      if (!blob) {
        showToast('Failed to encode PNG', 'error');
        return;
      }
      const buf = await blob.arrayBuffer();
      const res = await exportPngImage(new Uint8Array(buf));
      showToast('Saved to Pictures\\Desktop Canvas!', 'success');
      console.log('Exported PNG to:', res.path);
    } catch (err) {
      console.error('Failed to export PNG:', err);
      showToast('Export failed: ' + String(err), 'error');
    }
  };

  const showShortcutsDialog = () => {
    const existing = document.querySelector('dialog.shortcuts-dialog') as HTMLDialogElement | null;
    if (existing) {
      existing.close();
      existing.remove();
      return;
    }

    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog shortcuts-dialog';
    dialog.setAttribute('aria-labelledby', 'shortcutsTitle');
    dialog.setAttribute('closedby', 'any');

    const hk1 = settings.hotkey || 'F8';
    const hk2 = settings.hotkeySecondary;

    const groups: { heading: string; rows: [string, string][] }[] = [
      {
        heading: 'Tools & Creation',
        rows: [
          ['V / S', 'Select tool'],
          ['P / B', 'Pen tool'],
          ['H', 'Highlighter tool'],
          ['R', 'Shapes (Line / Arrow / Box / Oval)'],
          ['E', 'Eraser (Partial / Whole)'],
          ['N', 'New sticky note'],
          ['C', 'New interactive checklist'],
        ],
      },
      {
        heading: 'Drawing & Precision',
        rows: [
          ['[ / ]', 'Brush size smaller / larger'],
          ['1 – 6', 'Quick ink color swatch'],
          ['Shift + Drag', 'Straight line / constrain shape'],
          ['Alt + Drag', 'Center shape / bypass grid'],
          ['Right-click', 'Open context menu'],
          ['Triple-click', 'Quick note at cursor'],
        ],
      },
      {
        heading: 'Editing & Checklists',
        rows: [
          ['Ctrl+Z / Ctrl+Y', 'Undo / Redo'],
          ['Ctrl+D', 'Duplicate selection'],
          ['Ctrl+C / Ctrl+V', 'Copy / Paste selection or text'],
          ['Ctrl+A / Del', 'Select all ink / Delete'],
          ['Enter (in list)', 'Add checklist item below'],
          ['Ctrl+Enter', 'Check / uncheck item'],
        ],
      },
      {
        heading: 'Modes & Window',
        rows: [
          [hk2 ? `${hk1} / ${hk2}` : hk1, 'Toggle Edit / Wallpaper Mode'],
          ['Esc', 'Close overlay / Exit to desktop'],
          ['F11', 'Toggle fullscreen studio'],
          ['?', 'Toggle this shortcuts sheet'],
        ],
      },
    ];

    dialog.innerHTML = `
      <div class="shortcuts-header">
        <h1 id="shortcutsTitle" class="confirm-modal-title">Keyboard &amp; Stylus Shortcuts</h1>
        <form method="dialog"><button type="submit" class="btn-secondary shortcuts-close-btn" autofocus>Close</button></form>
      </div>
      <div class="shortcuts-grid">
        ${groups
          .map(
            (g) => `
          <section class="shortcuts-group">
            <h2>${g.heading}</h2>
            <dl>
              ${g.rows
                .map(
                  ([keys, desc]) => `
                <div class="shortcut-row">
                  <dt><kbd>${keys}</kbd></dt>
                  <dd>${desc}</dd>
                </div>
              `
                )
                .join('')}
            </dl>
          </section>
        `
          )
          .join('')}
      </div>
    `;

    document.body.appendChild(dialog);
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (ev: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (ev) => {
        pressedOutside = isOutside(ev);
      });
      dialog.addEventListener('pointerup', (ev) => {
        if (pressedOutside && isOutside(ev)) dialog.close('close');
      });
    }
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  };

  toolbarHUD = new FloatingToolbarHUD({
    container: hudContainer,
    inkEngine,
    backdropRenderer,
    initialSettings: settings,
    onToggleMode: async () => {
      await handleToggleMode();
    },
    onUpdateTheme: async (theme) => {
      settings.theme = theme;
      applyTheme(theme);
      try {
        const res = await updateSettings({ theme });
        settings = res.settings;
        toolbarHUD.setSettings(settings);
      } catch (err) {
        console.warn('Failed to persist theme:', err);
      }
    },
    onUpdateHotkeys: async (primary, secondary) => {
      try {
        const res = await updateSettings({
          hotkey: primary,
          hotkeySecondary: secondary,
        });
        settings = res.settings;
        toolbarHUD.setSettings(settings);
        if (res.warnings && res.warnings.length > 0) {
          showToast(res.warnings[0], 'warning', 5000);
        } else {
          showToast('Global shortcuts updated', 'success');
        }
      } catch (err) {
        console.error('Failed to update hotkeys:', err);
        showToast('Invalid shortcut: ' + String(err), 'error', 5000);
      }
    },
    onAddNote: () => {
      toolbarHUD.selectTool('select');
      const surface = getDefaultNoteSurface();
      textNotesManager.createNoteAt(window.innerWidth / 2 - 122, window.innerHeight / 2 - 91, {
        ...surface,
        mode: 'text',
        cascade: true,
      });
      sceneGraph.markDirty();
      syncUndoRedoUI();
    },
    onAddChecklist: () => {
      toolbarHUD.selectTool('select');
      const surface = getDefaultNoteSurface();
      textNotesManager.createNoteAt(window.innerWidth / 2 - 134, window.innerHeight / 2 - 118, {
        ...surface,
        mode: 'checklist',
        title: 'Checklist',
        cascade: true,
      });
      sceneGraph.markDirty();
      syncUndoRedoUI();
    },
    onAddImage: async (file) => {
      const img = await mediaManager.importImageFile(file);
      sceneGraph.markDirty();
      syncUndoRedoUI();
      if (img) {
        toolbarHUD.selectTool('select');
        mediaManager.selectImage(img.id);
        showToast('Image added to canvas', 'info');
      } else {
        showToast('Could not import image file', 'error');
      }
    },
    onUpdateBackdrop: async (backdrop) => {
      settings.backdrop = backdrop;
      backdropRenderer.setBackdrop(backdrop);
      sceneGraph.setDefaultBackdrop(backdrop);
      sceneGraph.markDirty();
      try {
        const res = await updateSettings({ backdrop });
        settings = res.settings;
        toolbarHUD.setSettings(settings);
      } catch (err) {
        console.warn('Failed to persist backdrop update:', err);
      }
    },
    onOpenWizard: async () => {
      await openWizard();
    },
    onOpenShortcuts: () => {
      showShortcutsDialog();
    },
    onToolChange: (tool) => {
      appEl.dataset.tool = tool;
      textNotesManager.setInteractive(tool === 'select' && currentMode === 'edit');
      if (tool !== 'select') {
        gizmo.detach();
        mediaManager.deselect();
        inkEngine.clearSelection();
        textNotesManager.selectNote(null);
      }
    },
    onUndo: () => {
      if (sceneGraph.undo()) {
        gizmo.detach();
        mediaManager.deselect();
        inkEngine.clearSelection();
      }
      syncUndoRedoUI();
    },
    onRedo: () => {
      if (sceneGraph.redo()) {
        gizmo.detach();
        mediaManager.deselect();
        inkEngine.clearSelection();
      }
      syncUndoRedoUI();
    },
    onClear: () => {
      gizmo.detach();
      inkEngine.clearSelection();
      mediaManager.deselect();
      textNotesManager.selectNote(null);
      sceneGraph.clearAll();
      syncUndoRedoUI();
      showToast('Canvas cleared', 'info');
    },
    onExportPng: exportCanvasPng,
    onPositionChange: () => scheduleSavePreferences(),
    onPreferencesChange: () => scheduleSavePreferences(),
  });

  if (settings.hudPosition) {
    toolbarHUD.setPosition(settings.hudPosition);
  }
  const initialTool: ToolType = settings.lastTool || 'pen';
  toolbarHUD.selectTool(initialTool, true);
  appEl.dataset.tool = initialTool;
  syncUndoRedoUI();

  const updateModeUI = async (mode: 'wallpaper' | 'edit', skipSave: boolean = false) => {
    const prevMode = currentMode;
    currentMode = mode;
    const isEdit = mode === 'edit';

    backdropCanvas.style.opacity = '1';
    closeContextMenu();

    if (isEdit) {
      modeDot.className = 'mode-dot edit';
      modeText.innerText = 'Edit Mode';
      inkEngine.setEnabled(true);
      mediaManager.setEnabled(true);
      textNotesManager.setEnabled(true);
      textNotesManager.setInteractive(toolbarHUD.getActiveTool() === 'select');
      toolbarHUD.show();
      syncUndoRedoUI();
      resizeAll();
      window.focus();
      window.requestAnimationFrame(() => window.focus());
    } else {
      modeDot.className = 'mode-dot';
      modeText.innerText = 'Wallpaper Mode';
      removeMarqueeBox();
      inkEngine.setEnabled(false);
      mediaManager.setEnabled(false);
      textNotesManager.setInteractive(false);
      textNotesManager.setEnabled(false);
      gizmo.detach();
      inkEngine.clearSelection();
      mediaManager.deselect();
      toolbarHUD.hide();

      if (prevMode === 'edit' && !skipSave) {
        await persistPreferencesNow();
        await sceneGraph.saveImmediately(true);
      }
    }
  };

  let transitioning = false;

  const handleToggleMode = async (forceTarget?: 'wallpaper' | 'edit') => {
    if (transitioning) return;
    transitioning = true;
    try {
      const nextMode = forceTarget || (currentMode === 'edit' ? 'wallpaper' : 'edit');
      if (nextMode === 'wallpaper') {
        try {
          textNotesManager.blurActiveNote();
          removeMarqueeBox();
          inkEngine.commitCurrentStroke();
          await persistPreferencesNow();
          await sceneGraph.saveImmediately(true);

          const { topology, placement, targetW, targetH } = await computeRenderPlacementAndTarget();
          const bytes = await sceneGraph.renderCompositeRasterBytes(
            targetW,
            targetH,
            placement,
            topology,
            { skipChecklists: true }
          );
          if (bytes) {
            await applyWallpaperSnapshot(bytes);
            showToast('Desktop wallpaper updated', 'success');
          }
        } catch (err) {
          console.warn('Failed to export wallpaper snapshot:', err);
        }
      }
      const res = await toggleMode(nextMode);
      await updateModeUI(res.mode as 'wallpaper' | 'edit', true);
    } catch {
      const nextMode = currentMode === 'wallpaper' ? 'edit' : 'wallpaper';
      await updateModeUI(nextMode, true);
    } finally {
      transitioning = false;
    }
  };

  let marqueeBoxEl: HTMLElement | null = null;
  let isMarqueeDragging = false;
  let marqueeStartX = 0;
  let marqueeStartY = 0;

  const removeMarqueeBox = () => {
    if (marqueeBoxEl && marqueeBoxEl.parentNode) {
      marqueeBoxEl.parentNode.removeChild(marqueeBoxEl);
    }
    marqueeBoxEl = null;
    isMarqueeDragging = false;
  };

  const selectInkStrokes = (ids: string[]) => {
    if (ids.length === 0) {
      inkEngine.clearSelection();
      gizmo.detach();
      return;
    }
    inkEngine.selectStrokes(ids);
    const bbox = inkEngine.getBoundingBox();
    if (!bbox) {
      gizmo.detach();
      return;
    }

    let snapshotStrokes = inkEngine.cloneSelectedStrokes();
    let initBbox = { ...bbox };
    let rotCenterX = bbox.x + bbox.width / 2;
    let rotCenterY = bbox.y + bbox.height / 2;

    gizmo.attach(
      {
        x: bbox.x,
        y: bbox.y,
        width: bbox.width,
        height: bbox.height,
        rotation: 0,
      },
      {
        onTransformStart: () => {
          inkEngine.saveUndoState();
          const curBbox = inkEngine.getBoundingBox();
          if (curBbox) {
            initBbox = { ...curBbox };
            rotCenterX = curBbox.x + curBbox.width / 2;
            rotCenterY = curBbox.y + curBbox.height / 2;
          }
          snapshotStrokes = inkEngine.cloneSelectedStrokes();
        },
        onTransformChange: (t, handle) => {
          inkEngine.transformSelectedStrokes(
            snapshotStrokes,
            initBbox,
            t,
            handle,
            { x: rotCenterX, y: rotCenterY }
          );
        },
        onTransformEnd: () => {
          const newBbox = inkEngine.getBoundingBox();
          if (newBbox) {
            initBbox = { ...newBbox };
            rotCenterX = newBbox.x + newBbox.width / 2;
            rotCenterY = newBbox.y + newBbox.height / 2;
            gizmo.updateTransform({
              x: newBbox.x,
              y: newBbox.y,
              width: newBbox.width,
              height: newBbox.height,
              rotation: 0,
            });
          }
          inkEngine.notifyChange();
          sceneGraph.markDirty();
          syncUndoRedoUI();
        },
        onDuplicate: () => {
          const pasted = inkEngine.pasteStrokes(inkEngine.cloneSelectedStrokes(), { x: 24, y: 24 });
          if (pasted.length > 0) {
            selectInkStrokes(pasted.map((s) => s.id));
            sceneGraph.markDirty();
            syncUndoRedoUI();
          }
        },
        onBringForward: () => {
          inkEngine.bringSelectedToFront();
          sceneGraph.markDirty();
        },
        onSendBackward: () => {
          inkEngine.sendSelectedToBack();
          sceneGraph.markDirty();
        },
        onDelete: () => {
          inkEngine.deleteSelectedStrokes();
          gizmo.detach();
          sceneGraph.markDirty();
          syncUndoRedoUI();
        },
      },
      false,
      true,
      true,
      false
    );
  };

  const isModalOpen = (): boolean => {
    return !wizardContainer.classList.contains('hidden') || !!document.querySelector('dialog[open]');
  };

  // Context Menu helpers (Popover + focusgroup with baseline fallbacks)
  const supportsPopover = Object.hasOwn(HTMLElement.prototype, 'popover');
  const supportsAnchorPos = typeof CSS !== 'undefined' && CSS.supports('position-area: block-end');
  const supportsFocusGroup = 'focusGroup' in HTMLElement.prototype;

  function closeContextMenu() {
    if (!canvasContextMenu) return;
    if (supportsPopover) {
      if (canvasContextMenu.matches(':popover-open')) {
        canvasContextMenu.hidePopover();
      }
    } else {
      canvasContextMenu.classList.remove('open-fallback');
    }
  }

  function openContextMenuAt(clientX: number, clientY: number) {
    if (currentMode !== 'edit' || isModalOpen()) return;
    toolbarHUD.closeActivePopover();

    const hitNote = textNotesManager.isPointInAnyNote(clientX, clientY);
    const hitStroke = !hitNote ? inkEngine.hitTest(clientX, clientY) : null;
    const hitImage = !hitNote && !hitStroke ? mediaManager.hitTest(clientX, clientY) : null;
    const backdrop = backdropRenderer.getBackdrop();
    const gridOn = backdrop.overlay?.kind && backdrop.overlay.kind !== 'none';

    const items: (
      | { kind: 'sep' }
      | { kind: 'btn'; label: string; hint?: string; danger?: boolean; action: () => void }
    )[] = [];

    if (hitNote) {
      items.push(
        {
          kind: 'btn',
          label: hitNote.mode === 'checklist' ? 'Convert to Plain Note' : 'Convert to Checklist',
          action: () => {
            toolbarHUD.selectTool('select');
            textNotesManager.toggleNoteMode(hitNote.id);
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: hitNote.collapsed ? 'Expand Note' : 'Collapse Note',
          action: () => {
            toolbarHUD.selectTool('select');
            textNotesManager.toggleNoteCollapse(hitNote.id);
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: hitNote.pinned ? 'Unpin Position' : 'Pin Note Position',
          action: () => {
            toolbarHUD.selectTool('select');
            textNotesManager.toggleNotePin(hitNote.id);
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: 'Duplicate Note',
          hint: 'Ctrl+D',
          action: () => {
            toolbarHUD.selectTool('select');
            textNotesManager.pasteNote(hitNote, { x: 24, y: 24 });
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: 'Bring to Front',
          action: () => {
            toolbarHUD.selectTool('select');
            textNotesManager.bringNoteToFront(hitNote.id);
          },
        },
        {
          kind: 'btn',
          label: 'Delete Note',
          hint: 'Del',
          danger: true,
          action: () => {
            textNotesManager.removeNote(hitNote.id);
            syncUndoRedoUI();
          },
        },
        { kind: 'sep' }
      );
    } else if (hitImage) {
      mediaManager.selectImage(hitImage.id);
      toolbarHUD.selectTool('select');
      items.push(
        {
          kind: 'btn',
          label: 'Duplicate Image',
          hint: 'Ctrl+D',
          action: () => {
            mediaManager.pasteImage(hitImage, { x: 24, y: 24 });
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: 'Bring Forward',
          action: () => mediaManager.bringForward(hitImage.id),
        },
        {
          kind: 'btn',
          label: 'Send Backward',
          action: () => mediaManager.sendBackward(hitImage.id),
        },
        {
          kind: 'btn',
          label: 'Delete Image',
          hint: 'Del',
          danger: true,
          action: () => {
            mediaManager.deleteSelected();
            syncUndoRedoUI();
          },
        },
        { kind: 'sep' }
      );
    } else if (hitStroke) {
      toolbarHUD.selectTool('select');
      selectInkStrokes([hitStroke.id]);
      items.push(
        {
          kind: 'btn',
          label: 'Duplicate Selection',
          hint: 'Ctrl+D',
          action: () => {
            const pasted = inkEngine.pasteStrokes(inkEngine.cloneSelectedStrokes(), { x: 24, y: 24 });
            if (pasted.length > 0) selectInkStrokes(pasted.map((s) => s.id));
            syncUndoRedoUI();
          },
        },
        {
          kind: 'btn',
          label: 'Delete Stroke',
          hint: 'Del',
          danger: true,
          action: () => {
            inkEngine.deleteSelectedStrokes();
            gizmo.detach();
            syncUndoRedoUI();
          },
        },
        { kind: 'sep' }
      );
    }

    items.push(
      {
        kind: 'btn',
        label: 'New Sticky Note Here',
        hint: 'N',
        action: () => {
          toolbarHUD.selectTool('select');
          const surface = getDefaultNoteSurface();
          textNotesManager.createNoteAt(clientX - 122, clientY - 36, { ...surface, mode: 'text' });
          sceneGraph.markDirty();
          syncUndoRedoUI();
        },
      },
      {
        kind: 'btn',
        label: 'New Checklist Here',
        hint: 'C',
        action: () => {
          toolbarHUD.selectTool('select');
          const surface = getDefaultNoteSurface();
          textNotesManager.createNoteAt(clientX - 134, clientY - 36, {
            ...surface,
            mode: 'checklist',
            title: 'Checklist',
          });
          sceneGraph.markDirty();
          syncUndoRedoUI();
        },
      },
      { kind: 'sep' },
      {
        kind: 'btn',
        label: gridOn ? 'Hide Grid Overlay' : 'Show Grid Overlay',
        action: () => {
          const cur = backdropRenderer.getBackdrop();
          const next: BackdropSchema = {
            ...cur,
            overlay: {
              kind: gridOn ? 'none' : 'grid',
              spacing: cur.overlay?.spacing || 32,
              opacity: gridOn ? 0 : 0.15,
              snapToGrid: !!cur.overlay?.snapToGrid,
            },
          };
          settings.backdrop = next;
          backdropRenderer.setBackdrop(next);
          sceneGraph.setDefaultBackdrop(next);
          sceneGraph.markDirty();
          void updateSettings({ backdrop: next }).catch(() => {});
        },
      },
      {
        kind: 'btn',
        label: 'Select All Strokes',
        hint: 'Ctrl+A',
        action: () => {
          const ids = inkEngine.selectAllStrokes();
          if (ids.length > 0) {
            mediaManager.deselect();
            textNotesManager.selectNote(null);
            toolbarHUD.selectTool('select');
            selectInkStrokes(ids);
          }
        },
      },
      {
        kind: 'btn',
        label: 'Export Canvas PNG',
        action: () => {
          void exportCanvasPng();
        },
      },
      {
        kind: 'btn',
        label: 'Keyboard Shortcuts...',
        hint: '?',
        action: () => showShortcutsDialog(),
      }
    );

    canvasContextMenu.innerHTML = '';
    const menuList = document.createElement('div');
    menuList.setAttribute('focusgroup', 'menu nomemory');
    menuList.setAttribute('aria-label', 'Canvas Context Menu');
    if (!supportsFocusGroup) {
      menuList.setAttribute('role', 'menu');
    }

    for (const entry of items) {
      if (entry.kind === 'sep') {
        const hr = document.createElement('hr');
        hr.setAttribute('aria-hidden', 'true');
        menuList.appendChild(hr);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        if (entry.danger) btn.className = 'danger';
        if (!supportsFocusGroup) btn.setAttribute('role', 'menuitem');

        const labelSpan = document.createElement('span');
        labelSpan.textContent = entry.label;
        btn.appendChild(labelSpan);

        if (entry.hint) {
          const hintSpan = document.createElement('span');
          hintSpan.className = 'hint';
          hintSpan.setAttribute('aria-hidden', 'true');
          hintSpan.textContent = entry.hint;
          btn.appendChild(hintSpan);
        }

        btn.addEventListener('click', () => {
          closeContextMenu();
          entry.action();
        });
        menuList.appendChild(btn);
      }
    }

    if (!supportsFocusGroup) {
      menuList.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(ev.key)) return;
        if (ev.key === 'Escape') {
          ev.preventDefault();
          closeContextMenu();
          return;
        }
        const buttons = Array.from(menuList.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (buttons.length === 0) return;
        const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        let next = 0;
        if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = buttons.length - 1;
        else if (ev.key === 'ArrowDown') next = (idx + 1) % buttons.length;
        else if (ev.key === 'ArrowUp') next = (idx - 1 + buttons.length) % buttons.length;
        ev.preventDefault();
        buttons[next].focus({ preventScroll: true });
      });
    }

    canvasContextMenu.appendChild(menuList);

    if (supportsPopover && supportsAnchorPos && typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype) {
      ctxMenuAnchor.style.left = `${clientX}px`;
      ctxMenuAnchor.style.top = `${clientY}px`;
      (canvasContextMenu as unknown as { showPopover: (opts?: { source?: HTMLElement }) => void }).showPopover({
        source: ctxMenuAnchor,
      });
    } else if (supportsPopover) {
      canvasContextMenu.showPopover();
      const rect = canvasContextMenu.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, clientX));
      const top = Math.min(window.innerHeight - rect.height - 8, Math.max(8, clientY));
      canvasContextMenu.style.left = `${Math.round(left)}px`;
      canvasContextMenu.style.top = `${Math.round(top)}px`;
    } else {
      canvasContextMenu.classList.add('open-fallback');
      const rect = canvasContextMenu.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, clientX));
      const top = Math.min(window.innerHeight - rect.height - 8, Math.max(8, clientY));
      canvasContextMenu.style.left = `${Math.round(left)}px`;
      canvasContextMenu.style.top = `${Math.round(top)}px`;
    }
  }

  // Track stationary triple-clicks (ignoring strokes/drag) + right-click context menu
  let tapCount = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let lastTapTime = 0;
  let pendingTapDown: { x: number; y: number; time: number; pointerId: number } | null = null;
  let pendingRightClick: { x: number; y: number; pointerId: number } | null = null;

  appEl.addEventListener('pointerdown', (e: PointerEvent) => {
    if (currentMode !== 'edit' || isModalOpen()) return;
    const target = e.target as HTMLElement;
    if (!target.closest('#canvasContextMenu')) {
      closeContextMenu();
    }

    if (
      target.closest('#hudContainer') ||
      target.closest('#topBarControls') ||
      target.closest('#wizardContainer') ||
      target.closest('#canvasContextMenu') ||
      target.closest('.hud-popover') ||
      target.closest('.note-style-popover')
    ) {
      return;
    }

    if (e.button === 2 && e.pointerType === 'mouse' && !target.closest('.note-content') && !target.closest('.note-check-text') && !target.closest('.note-title-input')) {
      pendingRightClick = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      return;
    }

    if (
      target.closest('.text-note-container') ||
      target.closest('.transform-gizmo')
    ) {
      return;
    }

    if (e.button === 0) {
      pendingTapDown = { x: e.clientX, y: e.clientY, time: performance.now(), pointerId: e.pointerId };
    }

    if (inkEngine.isStylusEraser(e)) return;

    const isSelectButton = inkEngine.isStylusSelect(e);
    const tool = inkEngine.getBrushSettings().tool;
    const isSelectionAction = (tool === 'select' && e.button === 0) || isSelectButton;

    if (!isSelectionAction) {
      if (gizmo.isAttached() || inkEngine.hasSelection() || mediaManager.hasSelection()) {
        mediaManager.deselect();
        inkEngine.clearSelection();
        gizmo.detach();
      }
      textNotesManager.blurActiveNote();
      textNotesManager.selectNote(null);
      return;
    }

    textNotesManager.blurActiveNote();
    textNotesManager.selectNote(null);

    const hitAbove = mediaManager.hitTestAboveInk(e.clientX, e.clientY);
    if (hitAbove) {
      inkEngine.clearSelection();
      mediaManager.selectImage(hitAbove.id);
      return;
    }

    const hitStroke = inkEngine.hitTest(e.clientX, e.clientY);
    if (hitStroke) {
      mediaManager.deselect();
      if (e.shiftKey && inkEngine.hasSelection()) {
        const currentIds = inkEngine.getSelectedStrokes().map((s) => s.id);
        const exists = currentIds.includes(hitStroke.id);
        const nextIds = exists
          ? currentIds.filter((id) => id !== hitStroke.id)
          : [...currentIds, hitStroke.id];
        selectInkStrokes(nextIds);
      } else {
        selectInkStrokes([hitStroke.id]);
      }
      return;
    }

    const hitBelow = mediaManager.hitTestBelowInk(e.clientX, e.clientY);
    if (hitBelow) {
      inkEngine.clearSelection();
      mediaManager.selectImage(hitBelow.id);
      return;
    }

    mediaManager.deselect();
    inkEngine.clearSelection();
    gizmo.detach();

    isMarqueeDragging = true;
    marqueeStartX = e.clientX;
    marqueeStartY = e.clientY;

    marqueeBoxEl = document.createElement('div');
    marqueeBoxEl.className = 'marquee-selection-box';
    marqueeBoxEl.style.left = `${marqueeStartX}px`;
    marqueeBoxEl.style.top = `${marqueeStartY}px`;
    marqueeBoxEl.style.width = '0px';
    marqueeBoxEl.style.height = '0px';
    appEl.appendChild(marqueeBoxEl);

    const onPointerMove = (ev: PointerEvent) => {
      if (!isMarqueeDragging || !marqueeBoxEl) return;
      const curX = ev.clientX;
      const curY = ev.clientY;
      const left = Math.min(marqueeStartX, curX);
      const top = Math.min(marqueeStartY, curY);
      const width = Math.abs(curX - marqueeStartX);
      const height = Math.abs(curY - marqueeStartY);
      marqueeBoxEl.style.left = `${left}px`;
      marqueeBoxEl.style.top = `${top}px`;
      marqueeBoxEl.style.width = `${width}px`;
      marqueeBoxEl.style.height = `${height}px`;
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!isMarqueeDragging) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const curX = ev.clientX;
      const curY = ev.clientY;
      const left = Math.min(marqueeStartX, curX);
      const top = Math.min(marqueeStartY, curY);
      const width = Math.abs(curX - marqueeStartX);
      const height = Math.abs(curY - marqueeStartY);

      removeMarqueeBox();

      if (width >= 6 && height >= 6) {
        const box = { left, top, right: left + width, bottom: top + height };
        const matchingStrokes = inkEngine.hitTestBox(box);
        const matchingImages = mediaManager.hitTestBox(box);

        if (matchingStrokes.length > 0) {
          mediaManager.deselect();
          selectInkStrokes(matchingStrokes.map((s) => s.id));
        } else if (matchingImages.length > 0) {
          inkEngine.clearSelection();
          const topImage = matchingImages[matchingImages.length - 1];
          mediaManager.selectImage(topImage.id);
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  });

  window.addEventListener('pointerup', (e: PointerEvent) => {
    if (pendingRightClick && e.pointerId === pendingRightClick.pointerId) {
      const rc = pendingRightClick;
      pendingRightClick = null;
      if (Math.hypot(e.clientX - rc.x, e.clientY - rc.y) <= 5) {
        openContextMenuAt(e.clientX, e.clientY);
      }
      return;
    }

    if (!pendingTapDown || e.pointerId !== pendingTapDown.pointerId) return;
    const tapInfo = pendingTapDown;
    pendingTapDown = null;

    if (currentMode !== 'edit' || isModalOpen() || document.querySelector('.hud-popover')) {
      tapCount = 0;
      return;
    }

    const now = performance.now();
    const moveDist = Math.hypot(e.clientX - tapInfo.x, e.clientY - tapInfo.y);
    const pressDuration = now - tapInfo.time;
    if (moveDist > 5 || pressDuration > 300) {
      tapCount = 0;
      return;
    }

    const distFromLast = Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY);
    if (now - lastTapTime <= 450 && distFromLast < 20) {
      tapCount++;
    } else {
      tapCount = 1;
    }
    lastTapX = e.clientX;
    lastTapY = e.clientY;
    lastTapTime = now;

    if (tapCount >= 3) {
      tapCount = 0;
      if (inkEngine.getBrushSettings().tool === 'pen' || inkEngine.getBrushSettings().tool === 'highlighter') {
        inkEngine.removeRecentTapStrokesNear(e.clientX, e.clientY, 12, 3);
      }
      const existingNote = textNotesManager.isPointInAnyNote(e.clientX, e.clientY);
      toolbarHUD.selectTool('select');
      if (existingNote) {
        textNotesManager.selectNote(existingNote.id);
        textNotesManager.bringNoteToFront(existingNote.id);
        return;
      }
      const surface = getDefaultNoteSurface();
      textNotesManager.createNoteAt(e.clientX - 122, e.clientY - 40, surface);
      sceneGraph.markDirty();
      syncUndoRedoUI();
    }
  });

  modeIndicator.addEventListener('click', () => {
    handleToggleMode();
  });

  const fullscreenToggleBtn = document.getElementById('fullscreenToggleBtn');
  const fsIconExpand = document.getElementById('fsIconExpand');
  const fsIconCompress = document.getElementById('fsIconCompress');

  const updateFullscreenIcons = (isFullscreen: boolean) => {
    if (isFullscreen) {
      fsIconExpand?.classList.add('hidden');
      fsIconCompress?.classList.remove('hidden');
    } else {
      fsIconExpand?.classList.remove('hidden');
      fsIconCompress?.classList.add('hidden');
    }
  };

  fullscreenToggleBtn?.addEventListener('click', async () => {
    try {
      const isFs = await toggleFullscreen();
      updateFullscreenIcons(isFs);
      resizeAll();
    } catch (err) {
      console.warn('Toggle fullscreen failed:', err);
    }
  });

  const closeToWallpaperBtn = document.getElementById('closeToWallpaperBtn');
  closeToWallpaperBtn?.addEventListener('click', () => {
    handleToggleMode('wallpaper');
  });

  const isTypingActive = (): boolean => {
    const activeEl = document.activeElement as HTMLElement | null;
    if (!activeEl) return false;
    if (activeEl.closest('.note-content') || activeEl.isContentEditable) return true;
    if (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT') return true;
    if (activeEl.tagName === 'INPUT') {
      const type = (activeEl as HTMLInputElement).type.toLowerCase();
      return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file'].includes(type);
    }
    return false;
  };

  const applyPastedPayload = (payload: InternalClipboard, offsetMult: number): boolean => {
    const offset = { x: 24 * offsetMult, y: 24 * offsetMult };
    if (payload.kind === 'strokes' && payload.strokes.length > 0) {
      const pasted = inkEngine.pasteStrokes(payload.strokes, offset);
      if (pasted.length > 0) {
        mediaManager.deselect();
        textNotesManager.selectNote(null);
        toolbarHUD.selectTool('select');
        selectInkStrokes(pasted.map((s) => s.id));
        sceneGraph.markDirty();
        syncUndoRedoUI();
        return true;
      }
    } else if (payload.kind === 'image') {
      inkEngine.clearSelection();
      textNotesManager.selectNote(null);
      toolbarHUD.selectTool('select');
      mediaManager.pasteImage(payload.image, offset);
      sceneGraph.markDirty();
      syncUndoRedoUI();
      return true;
    } else if (payload.kind === 'note') {
      inkEngine.clearSelection();
      mediaManager.deselect();
      gizmo.detach();
      toolbarHUD.selectTool('select');
      textNotesManager.pasteNote(payload.note, offset);
      sceneGraph.markDirty();
      syncUndoRedoUI();
      return true;
    }
    return false;
  };

  const duplicateSelection = (): boolean => {
    if (inkEngine.hasSelection()) {
      const pasted = inkEngine.pasteStrokes(inkEngine.cloneSelectedStrokes(), { x: 24, y: 24 });
      if (pasted.length > 0) {
        selectInkStrokes(pasted.map((s) => s.id));
        sceneGraph.markDirty();
        syncUndoRedoUI();
        return true;
      }
    } else if (mediaManager.hasSelection()) {
      const img = mediaManager.cloneSelectedImage();
      if (img) {
        mediaManager.pasteImage(img, { x: 24, y: 24 });
        sceneGraph.markDirty();
        syncUndoRedoUI();
        return true;
      }
    } else if (textNotesManager.getActiveNoteId()) {
      const note = textNotesManager.cloneSelectedNote();
      if (note) {
        textNotesManager.pasteNote(note, { x: 24, y: 24 });
        sceneGraph.markDirty();
        syncUndoRedoUI();
        return true;
      }
    }
    return false;
  };

  window.addEventListener('keydown', async (e) => {
    const isTyping = isTypingActive();
    const modalOpen = isModalOpen();
    const popoverOpen = !!document.querySelector('.hud-popover');
    const menuOpen = supportsPopover && canvasContextMenu?.matches(':popover-open');

    if (e.key === 'Escape') {
      if (document.querySelector('dialog[open]')) {
        return;
      }
      if (menuOpen) {
        closeContextMenu();
        return;
      }
      if (!wizardContainer.classList.contains('hidden')) {
        e.preventDefault();
        activeWizard?.cancel();
        return;
      }
      if (popoverOpen) {
        return;
      }
      if (isTyping) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        textNotesManager.selectNote(null);
        return;
      }
      if (gizmo.isAttached() || inkEngine.hasSelection() || mediaManager.hasSelection()) {
        e.preventDefault();
        gizmo.detach();
        mediaManager.deselect();
        inkEngine.clearSelection();
        return;
      }
      if (currentMode === 'edit') {
        e.preventDefault();
        textNotesManager.selectNote(null);
        handleToggleMode('wallpaper');
      }
      return;
    }

    if (e.key === 'F8' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && !modalOpen) {
      const activeEl = document.activeElement as HTMLElement | null;
      if (!activeEl?.classList.contains('hotkey-input')) {
        e.preventDefault();
        if (currentMode === 'edit') {
          handleToggleMode('wallpaper');
        }
        return;
      }
    }

    if (e.key === 'F11' && !isTyping && !modalOpen) {
      e.preventDefault();
      try {
        const isFs = await toggleFullscreen();
        updateFullscreenIcons(isFs);
        resizeAll();
      } catch (err) {
        console.warn('Toggle fullscreen failed:', err);
      }
      return;
    }

    if (currentMode !== 'edit' || modalOpen) return;

    const modCtrl = e.ctrlKey && !e.altKey && !e.metaKey;
    const keyLower = e.key.toLowerCase();

    if (!isTyping && modCtrl && keyLower === 'z') {
      e.preventDefault();
      gizmo.detach();
      mediaManager.deselect();
      inkEngine.clearSelection();
      if (e.shiftKey) sceneGraph.redo();
      else sceneGraph.undo();
      syncUndoRedoUI();
      return;
    }
    if (!isTyping && modCtrl && keyLower === 'y') {
      e.preventDefault();
      gizmo.detach();
      mediaManager.deselect();
      inkEngine.clearSelection();
      sceneGraph.redo();
      syncUndoRedoUI();
      return;
    }
    if (!isTyping && modCtrl && keyLower === 'd') {
      if (duplicateSelection()) {
        e.preventDefault();
      }
      return;
    }

    if (!isTyping && !popoverOpen && modCtrl && keyLower === 'a') {
      const ids = inkEngine.selectAllStrokes();
      if (ids.length > 0) {
        e.preventDefault();
        mediaManager.deselect();
        textNotesManager.selectNote(null);
        toolbarHUD.selectTool('select');
        selectInkStrokes(ids);
      }
      return;
    }

    if (!isTyping && !popoverOpen && (e.key === 'Delete' || e.key === 'Backspace')) {
      if (inkEngine.hasSelection()) {
        e.preventDefault();
        inkEngine.deleteSelectedStrokes();
        gizmo.detach();
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (mediaManager.hasSelection()) {
        e.preventDefault();
        mediaManager.deleteSelected();
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (textNotesManager.getActiveNoteId()) {
        e.preventDefault();
        if (textNotesManager.removeSelectedNote()) {
          sceneGraph.markDirty();
          syncUndoRedoUI();
        }
      }
      return;
    }

    if (!isTyping && modCtrl && keyLower === 'c') {
      let copied: InternalClipboard | null = null;
      if (inkEngine.hasSelection()) {
        copied = { kind: 'strokes', strokes: inkEngine.cloneSelectedStrokes() };
      } else if (mediaManager.hasSelection()) {
        const img = mediaManager.cloneSelectedImage();
        if (img) copied = { kind: 'image', image: img };
      } else if (textNotesManager.getActiveNoteId()) {
        const note = textNotesManager.cloneSelectedNote();
        if (note) copied = { kind: 'note', note };
      }

      if (copied) {
        e.preventDefault();
        internalClipboard = copied;
        pasteOffsetCount = 0;
        try {
          await navigator.clipboard.writeText(
            JSON.stringify({ type: 'desktop-canvas-clipboard', version: 2, payload: copied })
          );
        } catch {}
      }
      return;
    }

    if (!isTyping && modCtrl && keyLower === 'x') {
      let cut: InternalClipboard | null = null;
      if (inkEngine.hasSelection()) {
        cut = { kind: 'strokes', strokes: inkEngine.cloneSelectedStrokes() };
        inkEngine.deleteSelectedStrokes();
        gizmo.detach();
      } else if (mediaManager.hasSelection()) {
        const img = mediaManager.cloneSelectedImage();
        if (img) {
          cut = { kind: 'image', image: img };
          mediaManager.deleteSelected();
        }
      } else if (textNotesManager.getActiveNoteId()) {
        const note = textNotesManager.cloneSelectedNote();
        if (note && textNotesManager.removeSelectedNote()) {
          cut = { kind: 'note', note };
        }
      }

      if (cut) {
        e.preventDefault();
        internalClipboard = cut;
        pasteOffsetCount = 0;
        sceneGraph.markDirty();
        syncUndoRedoUI();
        try {
          await navigator.clipboard.writeText(
            JSON.stringify({ type: 'desktop-canvas-clipboard', version: 2, payload: cut })
          );
        } catch {}
      }
      return;
    }

    if (
      !isTyping &&
      !popoverOpen &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    ) {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && (activeEl.closest('.floating-hud') || activeEl.tagName === 'INPUT')) {
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;

      if (inkEngine.hasSelection()) {
        e.preventDefault();
        inkEngine.saveUndoState();
        inkEngine.moveSelectedStrokes(dx, dy);
        const bbox = inkEngine.getBoundingBox();
        if (bbox) {
          gizmo.updateTransform({ x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height, rotation: 0 });
        }
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (mediaManager.hasSelection()) {
        e.preventDefault();
        mediaManager.moveSelectedImage(dx, dy);
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (textNotesManager.getActiveNoteId()) {
        e.preventDefault();
        textNotesManager.moveSelectedNote(dx, dy);
        sceneGraph.markDirty();
        syncUndoRedoUI();
      }
      return;
    }

    if (!isTyping && !popoverOpen && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.key === '?') {
        e.preventDefault();
        showShortcutsDialog();
      } else if (keyLower === 'e') {
        e.preventDefault();
        const curTool = inkEngine.getBrushSettings().tool;
        toolbarHUD.selectTool(curTool === 'eraser' ? 'pen' : 'eraser');
      } else if (keyLower === 'p' || keyLower === 'b') {
        e.preventDefault();
        toolbarHUD.selectTool('pen');
      } else if (keyLower === 'h') {
        e.preventDefault();
        toolbarHUD.selectTool('highlighter');
      } else if (keyLower === 'r') {
        e.preventDefault();
        toolbarHUD.selectTool('shape');
      } else if (keyLower === 's' || keyLower === 'v') {
        e.preventDefault();
        toolbarHUD.selectTool('select');
      } else if (keyLower === 'n') {
        e.preventDefault();
        toolbarHUD.selectTool('select');
        const surface = getDefaultNoteSurface();
        textNotesManager.createNoteAt(window.innerWidth / 2 - 122, window.innerHeight / 2 - 91, {
          ...surface,
          mode: 'text',
          cascade: true,
        });
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (keyLower === 'c') {
        e.preventDefault();
        toolbarHUD.selectTool('select');
        const surface = getDefaultNoteSurface();
        textNotesManager.createNoteAt(window.innerWidth / 2 - 134, window.innerHeight / 2 - 118, {
          ...surface,
          mode: 'checklist',
          title: 'Checklist',
          cascade: true,
        });
        sceneGraph.markDirty();
        syncUndoRedoUI();
      } else if (/^[1-6]$/.test(e.key)) {
        const curTool = inkEngine.getBrushSettings().tool;
        if (curTool === 'pen' || curTool === 'highlighter' || curTool === 'shape') {
          e.preventDefault();
          const idx = parseInt(e.key, 10) - 1;
          const list = curTool === 'highlighter' ? HIGHLIGHTER_PRESET_COLORS : PEN_PRESET_COLORS;
          if (list[idx]) {
            inkEngine.setColor(list[idx]);
            toolbarHUD.refreshToolIndicators();
            scheduleSavePreferences();
          }
        }
      } else if (e.key === '[' || e.key === ']') {
        const curTool = inkEngine.getBrushSettings().tool;
        if (curTool === 'pen' || curTool === 'highlighter' || curTool === 'shape' || curTool === 'eraser') {
          e.preventDefault();
          const delta = e.key === ']' ? 2 : -2;
          const nextWidth = Math.max(1, Math.min(64, inkEngine.getBrushSettings().width + delta));
          inkEngine.setWidth(nextWidth);
          toolbarHUD.renderSubBar();
          scheduleSavePreferences();
          showToast(`${curTool.charAt(0).toUpperCase() + curTool.slice(1)} size: ${nextWidth}px`, 'info', 1000);
        }
      }
    }
  });

  window.addEventListener('paste', async (e: ClipboardEvent) => {
    if (currentMode !== 'edit' || isModalOpen() || isTypingActive()) return;

    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            e.stopPropagation();
            const img = await mediaManager.importImageFile(file);
            if (img) {
              toolbarHUD.selectTool('select');
              mediaManager.selectImage(img.id);
              sceneGraph.markDirty();
              syncUndoRedoUI();
              showToast('Pasted image onto canvas', 'info');
            }
            return;
          }
        }
      }
    }

    const text = e.clipboardData?.getData('text/plain');
    if (text && (text.includes('desktop-canvas-clipboard') || text.includes('desktop-canvas-ink'))) {
      try {
        const data = JSON.parse(text);
        if (data?.type === 'desktop-canvas-clipboard' && data.payload) {
          e.preventDefault();
          e.stopPropagation();
          pasteOffsetCount += 1;
          applyPastedPayload(data.payload as InternalClipboard, pasteOffsetCount);
          return;
        }
        if (data?.type === 'desktop-canvas-ink' && Array.isArray(data.strokes)) {
          e.preventDefault();
          e.stopPropagation();
          pasteOffsetCount += 1;
          applyPastedPayload({ kind: 'strokes', strokes: data.strokes }, pasteOffsetCount);
          return;
        }
      } catch {}
    }

    if (text && text.trim().length > 0) {
      e.preventDefault();
      e.stopPropagation();
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const looksLikeList =
        lines.length >= 2 && lines.some((l) => /^\s*(?:[-*•]\s*)?\[(?:x|X|\s)?\]|^\s*[-*•]\s+/.test(l));
      const surface = getDefaultNoteSurface();
      toolbarHUD.selectTool('select');
      if (looksLikeList) {
        textNotesManager.createNoteAt(window.innerWidth / 2 - 134, window.innerHeight / 2 - 118, {
          ...surface,
          mode: 'checklist',
          title: 'Pasted Checklist',
          checklist: parseChecklistLines(text),
          cascade: true,
        });
        showToast('Pasted text as Checklist', 'info');
      } else {
        textNotesManager.createNoteAt(window.innerWidth / 2 - 122, window.innerHeight / 2 - 91, {
          ...surface,
          mode: 'text',
          content: text.trim(),
          cascade: true,
        });
        showToast('Pasted text as Sticky Note', 'info');
      }
      sceneGraph.markDirty();
      syncUndoRedoUI();
      return;
    }

    if (internalClipboard) {
      e.preventDefault();
      e.stopPropagation();
      pasteOffsetCount += 1;
      applyPastedPayload(internalClipboard, pasteOffsetCount);
    }
  });

  window.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.closest('.note-content') || target.closest('.note-check-text') || target.closest('.note-title-input'))) {
      return;
    }
    e.preventDefault();
  });

  const resizeAll = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;
    backdropRenderer.resize(w, h);
    mediaManager.resize(w, h);
    inkEngine.resize(w, h);
    textNotesManager.clampAllToViewport(w, h);
  };
  window.addEventListener('resize', resizeAll);
  resizeAll();

  window.addEventListener('beforeunload', () => {
    void persistPreferencesNow();
    void sceneGraph.saveImmediately(false);
  });

  try {
    await onModeChanged(async (mode) => {
      const target = mode as 'wallpaper' | 'edit';
      if (currentMode !== target) {
        await updateModeUI(target, false);
      }
    });
  } catch (e) {
    console.warn('Mode change listener registration skipped (browser mode):', e);
  }

  try {
    await onDisplayBoundsChanged((_topology) => resizeAll());
  } catch (e) {
    console.warn('Display bounds listener registration skipped (browser mode):', e);
  }

  try {
    await onRequestToggleMode(async () => {
      await handleToggleMode();
    });
  } catch (e) {
    console.warn('Request-toggle-mode listener registration skipped:', e);
  }

  try {
    await onRequestSaveBeforeQuit(async () => {
      textNotesManager.blurActiveNote();
      inkEngine.commitCurrentStroke();
      await persistPreferencesNow();
      await sceneGraph.saveImmediately(true);
      await confirmQuit();
    });
  } catch (e) {
    console.warn('Request-save-before-quit listener registration skipped:', e);
  }

  const setWorkspaceInert = (inert: boolean) => {
    hudContainer.inert = inert;
    topBarControls.inert = inert;
    notesLayer.inert = inert;
    gizmoLayer.inert = inert;
  };

  const openWizard = async () => {
    toolbarHUD.closeActivePopover();
    closeContextMenu();
    setWorkspaceInert(true);
    wizardContainer.classList.remove('hidden');

    let topology: DisplayTopology = {
      virtualX: 0,
      virtualY: 0,
      virtualWidth: window.innerWidth,
      virtualHeight: window.innerHeight,
      monitors: [],
    };

    try {
      topology = await getDisplayBounds();
    } catch (e) {
      console.warn('Display topology fetch fallback:', e);
    }

    const prevBackdrop = structuredClone(settings.backdrop || defaultBackdrop);
    const prevTheme = settings.theme;

    activeWizard = new SetupWizard({
      container: wizardContainer,
      initialSettings: settings,
      topology,
      backdropRenderer,
      onComplete: async (updatedSettings) => {
        settings = updatedSettings;
        activeWizard = null;
        applyTheme(settings.theme);
        backdropRenderer.setBackdrop(settings.backdrop);
        sceneGraph.setDefaultBackdrop(settings.backdrop);
        toolbarHUD.setSettings(settings);
        setWorkspaceInert(false);
        wizardContainer.classList.add('hidden');
        await updateModeUI('edit');
        showToast('Settings saved', 'success');
      },
      onCancel: async () => {
        activeWizard = null;
        applyTheme(prevTheme);
        backdropRenderer.setBackdrop(prevBackdrop);
        setWorkspaceInert(false);
        wizardContainer.classList.add('hidden');
      },
    });
  };

  try {
    await listen<string>('hotkey-failed', (event) => {
      showToast(event.payload, 'warning', 6000);
    });
  } catch (e) {
    console.warn('Hotkey-failed listener registration skipped:', e);
  }

  try {
    const startupWarnings = await getStartupWarnings();
    for (const w of startupWarnings) {
      showToast(w, 'warning', 6000);
    }
  } catch {}

  try {
    await onCanvasExternalUpdate((updatedNotes) => {
      textNotesManager.applyExternalNoteUpdates(updatedNotes);
    });
  } catch (e) {
    console.warn('External canvas update listener registration skipped (browser mode):', e);
  }

  try {
    await onShowWizard(async () => {
      await updateModeUI('edit');
      await openWizard();
    });
  } catch (e) {
    console.warn('Show-wizard event listener skipped (browser mode):', e);
  }

  let initialMode: 'wallpaper' | 'edit' = 'edit';
  try {
    const modeRes = await getMode();
    if (modeRes.mode === 'wallpaper') {
      initialMode = 'wallpaper';
    }
  } catch (e) {
    console.warn('Failed to query initial mode:', e);
  }
  await updateModeUI(initialMode, true);

  if (!settings.firstRunCompleted) {
    await openWizard();
  }
}

window.addEventListener('error', (e) => {
  console.error('Frontend runtime error:', e.error || e.message);
});

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
