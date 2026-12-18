import { BackdropRenderer } from '../canvas/backdrop';
import { InkingEngine } from '../canvas/ink-engine';
import { EraserMode, ShapeKind, ToolType } from '../canvas/stroke';
import { getAssetBlobUrl, importImage, loadAssetImage } from '../ipc-client';
import { BackdropSchema, SettingsSchema } from '../types/schema';
import { Popover } from './popover';

export interface FloatingToolbarOptions {
  container: HTMLElement;
  inkEngine: InkingEngine;
  backdropRenderer?: BackdropRenderer;
  initialSettings?: SettingsSchema;
  onToggleMode: () => void;
  onAddNote?: () => void;
  onAddChecklist?: () => void;
  onAddImage?: (file: File) => void;
  onUpdateBackdrop?: (backdrop: BackdropSchema) => void;
  onUpdateTheme?: (theme: 'dark' | 'light' | 'auto') => void;
  onUpdateHotkeys?: (primary: string, secondary: string) => void;
  onOpenWizard?: () => void;
  onOpenShortcuts?: () => void;
  onToolChange?: (tool: ToolType) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onClear?: () => void;
  onExportPng?: () => void;
  onPositionChange?: (pos: { x: number; y: number } | null) => void;
  onPreferencesChange?: () => void;
}

function escapeAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatHotkeyFromKeyEvent(e: KeyboardEvent): string | null {
  const ignoredKeys = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock']);
  if (ignoredKeys.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let mainKey = e.key;
  if (mainKey === ' ') mainKey = 'Space';
  else if (mainKey.startsWith('Arrow')) mainKey = mainKey.slice(5);
  else if (/^f\d{1,2}$/i.test(mainKey)) mainKey = mainKey.toUpperCase();
  else if (mainKey.length === 1) mainKey = mainKey.toUpperCase();
  else if (mainKey === 'Esc') mainKey = 'Escape';

  parts.push(mainKey);
  return parts.join('+');
}

function getShapeIconSvg(kind: ShapeKind, size: number = 15): string {
  if (kind === 'line') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="19" x2="19" y2="5"/></svg>`;
  }
  if (kind === 'rect') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>`;
  }
  if (kind === 'ellipse') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="19" x2="19" y2="5"/><polyline points="10 5 19 5 19 14"/></svg>`;
}

export function showConfirmDialog(options: {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog';
    dialog.setAttribute('aria-labelledby', 'confirmDialogTitle');
    dialog.setAttribute('closedby', 'any');

    const titleEl = document.createElement('h1');
    titleEl.id = 'confirmDialogTitle';
    titleEl.className = 'confirm-modal-title';
    titleEl.textContent = options.title;

    const msgEl = document.createElement('p');
    msgEl.className = 'confirm-modal-message';
    msgEl.textContent = options.message;

    const form = document.createElement('form');
    form.method = 'dialog';
    form.className = 'confirm-modal-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'submit';
    cancelBtn.value = 'cancel';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.textContent = options.cancelText || 'Cancel';
    cancelBtn.autofocus = true;

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'submit';
    confirmBtn.value = 'confirm';
    confirmBtn.className = options.danger ? 'btn-danger' : 'btn-primary';
    confirmBtn.textContent = options.confirmText || 'Confirm';

    form.appendChild(cancelBtn);
    form.appendChild(confirmBtn);
    dialog.appendChild(titleEl);
    dialog.appendChild(msgEl);
    dialog.appendChild(form);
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
        if (pressedOutside && isOutside(ev)) {
          dialog.close('cancel');
        }
      });
    }

    dialog.addEventListener('close', () => {
      const confirmed = dialog.returnValue === 'confirm';
      dialog.returnValue = '';
      dialog.remove();
      resolve(confirmed);
    });

    dialog.showModal();
  });
}

export const PEN_PRESET_COLORS = [
  '#F5F5F7',
  '#5B8CFF',
  '#34D399',
  '#FBBF24',
  '#F87171',
  '#A78BFA',
  '#F472B6',
  '#1F2328',
];

export const HIGHLIGHTER_PRESET_COLORS = [
  '#FFE600',
  '#4ADE80',
  '#38BDF8',
  '#F472B6',
  '#FB923C',
  '#C084FC',
  '#FBBF24',
  '#A7F3D0',
];

export const PRESET_COLORS = PEN_PRESET_COLORS;

export class FloatingToolbarHUD {
  private container: HTMLElement;
  private dockElement: HTMLElement;
  private hudElement!: HTMLElement;
  private subBarElement!: HTMLElement;
  private inkEngine: InkingEngine;
  private initialSettings?: SettingsSchema;
  private onUpdateHotkeys?: (primary: string, secondary: string) => void;
  private onUpdateTheme?: (theme: 'dark' | 'light' | 'auto') => void;
  private backdropRenderer?: BackdropRenderer;
  private onToggleMode: () => void;
  private onAddNote?: () => void;
  private onAddChecklist?: () => void;
  private onAddImage?: (file: File) => void;
  private onUpdateBackdrop?: (backdrop: BackdropSchema) => void;
  private onOpenWizard?: () => void;
  private onOpenShortcuts?: () => void;
  private onToolChange?: (tool: ToolType) => void;
  private onUndo?: () => void;
  private onRedo?: () => void;
  private onClear?: () => void;
  private onExportPng?: () => void;
  private onPositionChange?: (pos: { x: number; y: number } | null) => void;
  private onPreferencesChange?: () => void;
  private activePopover: Popover | null = null;
  private activeTool: ToolType = 'pen';

  constructor(options: FloatingToolbarOptions) {
    this.container = options.container;
    this.inkEngine = options.inkEngine;
    this.backdropRenderer = options.backdropRenderer;
    this.initialSettings = options.initialSettings;
    this.onUpdateHotkeys = options.onUpdateHotkeys;
    this.onUpdateTheme = options.onUpdateTheme;
    this.onToggleMode = options.onToggleMode;
    this.onAddNote = options.onAddNote;
    this.onAddChecklist = options.onAddChecklist;
    this.onAddImage = options.onAddImage;
    this.onUpdateBackdrop = options.onUpdateBackdrop;
    this.onOpenWizard = options.onOpenWizard;
    this.onOpenShortcuts = options.onOpenShortcuts;
    this.onToolChange = options.onToolChange;
    this.onUndo = options.onUndo;
    this.onRedo = options.onRedo;
    this.onClear = options.onClear;
    this.onExportPng = options.onExportPng;
    this.onPositionChange = options.onPositionChange;
    this.onPreferencesChange = options.onPreferencesChange;

    this.dockElement = document.createElement('div');
    this.dockElement.className = 'hud-dock';
    this.dockElement.id = 'hudDock';

    this.render();
    this.container.appendChild(this.dockElement);
    window.addEventListener('resize', () => this.clampPosition());
  }

  public setSettings(settings: SettingsSchema): void {
    this.initialSettings = settings;
  }

  public closeActivePopover(): void {
    if (this.activePopover) {
      this.activePopover.close();
      this.activePopover = null;
    }
  }

  public show(): void {
    this.dockElement.classList.remove('hidden');
  }

  public hide(): void {
    this.dockElement.classList.add('hidden');
    this.closeActivePopover();
  }

  public updateUndoRedoState(canUndo: boolean, canRedo: boolean): void {
    const undoBtn = this.hudElement.querySelector('#undoBtn') as HTMLButtonElement | null;
    const redoBtn = this.hudElement.querySelector('#redoBtn') as HTMLButtonElement | null;
    if (undoBtn) {
      undoBtn.disabled = !canUndo;
      undoBtn.setAttribute('aria-disabled', String(!canUndo));
    }
    if (redoBtn) {
      redoBtn.disabled = !canRedo;
      redoBtn.setAttribute('aria-disabled', String(!canRedo));
    }
  }

  public refreshToolIndicators(): void {
    const penSwatch = this.hudElement.querySelector('#penToolColorDot') as HTMLElement | null;
    if (penSwatch) penSwatch.style.background = this.inkEngine.getPenPreferences().color;

    const hlSwatch = this.hudElement.querySelector('#hlToolColorDot') as HTMLElement | null;
    if (hlSwatch) hlSwatch.style.background = this.inkEngine.getHighlighterPreferences().color;

    const shapeIconHost = this.hudElement.querySelector('#shapeToolIconHost') as HTMLElement | null;
    if (shapeIconHost) {
      shapeIconHost.innerHTML = getShapeIconSvg(this.inkEngine.getShapeKind(), 15);
    }

    this.renderSubBar();
  }

  public render(): void {
    const penColor = this.inkEngine.getPenPreferences().color;
    const hlColor = this.inkEngine.getHighlighterPreferences().color;
    const shapeKind = this.inkEngine.getShapeKind();

    this.dockElement.innerHTML = `
      <div class="floating-hud" id="floatingToolbar" role="toolbar" aria-label="Canvas Drawing Tools">
        <button type="button" class="hud-drag-handle" title="Drag to move · Double-click to re-center · Arrow keys nudge" aria-label="Toolbar handle. Drag or use arrow keys to move.">
          <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
            <circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/>
            <circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/>
            <circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/>
          </svg>
        </button>

        <div class="hud-group tools-group">
          <button type="button" class="hud-tool-btn ${this.activeTool === 'select' ? 'active' : ''}" data-tool="select" aria-pressed="${this.activeTool === 'select'}" title="Select / Move / Edit Notes (V or S)">
            <svg class="tool-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 3l14 9-6 2-4 6z"/>
            </svg>
            <span class="tool-label">Select</span>
          </button>

          <button type="button" class="hud-tool-btn ${this.activeTool === 'pen' ? 'active' : ''}" data-tool="pen" aria-pressed="${this.activeTool === 'pen'}" title="Pen (P or B) · Hold Shift for straight line">
            <svg class="tool-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9"/>
              <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>
            </svg>
            <span class="tool-label">Pen</span>
            <span class="tool-swatch-indicator" id="penToolColorDot" style="background: ${escapeAttr(penColor)};" aria-hidden="true"></span>
          </button>

          <button type="button" class="hud-tool-btn ${this.activeTool === 'highlighter' ? 'active' : ''}" data-tool="highlighter" aria-pressed="${this.activeTool === 'highlighter'}" title="Highlighter (H)">
            <svg class="tool-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 11-6 6v3h9l3-3"/>
              <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>
            </svg>
            <span class="tool-label">Highlight</span>
            <span class="tool-swatch-indicator" id="hlToolColorDot" style="background: ${escapeAttr(hlColor)};" aria-hidden="true"></span>
          </button>

          <button type="button" class="hud-tool-btn ${this.activeTool === 'shape' ? 'active' : ''}" data-tool="shape" aria-pressed="${this.activeTool === 'shape'}" title="Shapes: Line / Arrow / Box / Circle (R)">
            <span class="tool-svg-host" id="shapeToolIconHost">${getShapeIconSvg(shapeKind, 15)}</span>
            <span class="tool-label">Shape</span>
          </button>

          <button type="button" class="hud-tool-btn ${this.activeTool === 'eraser' ? 'active' : ''}" data-tool="eraser" aria-pressed="${this.activeTool === 'eraser'}" title="Eraser (E)">
            <svg class="tool-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/>
              <path d="M22 21H7"/>
              <path d="m5 11 9 9"/>
            </svg>
            <span class="tool-label">Erase</span>
          </button>
        </div>

        <div class="hud-divider" aria-hidden="true"></div>

        <div class="hud-group content-group">
          <button type="button" class="hud-action-btn" id="addNoteBtn" title="New Sticky Note (N or triple-click)" aria-label="New Sticky Note">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8l-5-5z"/>
              <path d="M15 3v5h5"/>
              <line x1="8" y1="13" x2="16" y2="13"/>
              <line x1="8" y1="17" x2="13" y2="17"/>
            </svg>
          </button>
          <button type="button" class="hud-action-btn" id="addChecklistBtn" title="New Checklist Note (C)" aria-label="New Checklist Note">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="9 11 12 14 22 4"/>
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
            </svg>
          </button>
          <button type="button" class="hud-action-btn" id="addImageBtn" title="Insert Image (or Ctrl+V / drag & drop)" aria-label="Insert Image">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <circle cx="8.5" cy="8.5" r="1.5"/>
              <polyline points="21 15 16 10 5 21"/>
            </svg>
          </button>
          <input type="file" id="imageFileInput" accept="image/*" style="display: none;" />
          <button type="button" class="hud-action-btn has-label" id="backdropBtn" title="Backdrop, Theme, Grid & Shortcuts" aria-label="Canvas settings">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/>
              <circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/>
              <circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/>
              <circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/>
              <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>
            </svg>
            <span class="btn-text">Canvas</span>
          </button>
          <button type="button" class="hud-action-btn" id="exportPngBtn" title="Export PNG snapshot to Pictures\\Desktop Canvas" aria-label="Export PNG">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          </button>
        </div>

        <div class="hud-divider" aria-hidden="true"></div>

        <div class="hud-group action-group">
          <button type="button" class="hud-action-btn" id="undoBtn" title="Undo (Ctrl+Z)" aria-label="Undo">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 7v6h6"/>
              <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>
            </svg>
          </button>
          <button type="button" class="hud-action-btn" id="redoBtn" title="Redo (Ctrl+Y)" aria-label="Redo">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 7v6h-6"/>
              <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>
            </svg>
          </button>
          <button type="button" class="hud-action-btn danger" id="clearBtn" title="Clear Canvas" aria-label="Clear Canvas">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            </svg>
          </button>
          <button type="button" class="hud-action-btn" id="shortcutsHelpBtn" title="Keyboard & Stylus Shortcuts (?)" aria-label="Keyboard shortcuts">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"/>
              <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          </button>
        </div>

        <div class="hud-divider" aria-hidden="true"></div>

        <div class="hud-group transition-group">
          <button type="button" class="hud-mode-btn" id="toggleModeBtn" title="Apply Wallpaper & Hide Studio (Esc / F8)" aria-label="Switch to Wallpaper Mode">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m17 2 4 4-4 4"/>
              <path d="M3 11v-1a4 4 0 0 1 4-4h14"/>
              <path d="m7 22-4-4 4-4"/>
              <path d="M21 13v1a4 4 0 0 1-4 4H3"/>
            </svg>
            <span class="mode-btn-text">Wallpaper</span>
          </button>
        </div>
      </div>

      <div class="hud-subbar hidden" id="toolQuickSubbar" role="region" aria-label="Active tool quick options"></div>
    `;

    this.hudElement = this.dockElement.querySelector('#floatingToolbar') as HTMLElement;
    this.subBarElement = this.dockElement.querySelector('#toolQuickSubbar') as HTMLElement;

    this.bindEvents();
    this.bindDrag();
    this.renderSubBar();
  }

  public renderSubBar(): void {
    if (!this.subBarElement) return;
    if (this.activeTool === 'select') {
      this.subBarElement.classList.add('hidden');
      this.subBarElement.innerHTML = '';
      return;
    }

    this.subBarElement.classList.remove('hidden');

    if (this.activeTool === 'eraser') {
      const mode = this.inkEngine.getEraserMode();
      const width = Math.round(this.inkEngine.getEraserWidth());
      const sizes = [12, 24, 44];
      this.subBarElement.innerHTML = `
        <div class="subbar-seg" role="group" aria-label="Eraser mode">
          <button type="button" class="subbar-pill ${mode === 'partial' ? 'active' : ''}" data-eraser-mode="partial" title="Split and erase touched parts of strokes">Partial</button>
          <button type="button" class="subbar-pill ${mode === 'stroke' ? 'active' : ''}" data-eraser-mode="stroke" title="Erase entire stroke on touch">Whole</button>
        </div>
        <div class="subbar-sep"></div>
        <div class="subbar-seg" role="group" aria-label="Eraser size presets">
          ${sizes
            .map(
              (sz, i) => `
            <button type="button" class="subbar-size-btn ${Math.abs(width - sz) <= 2 ? 'active' : ''}" data-size="${sz}" title="Eraser ${sz}px">${['S', 'M', 'L'][i]}</button>
          `
            )
            .join('')}
        </div>
        <button type="button" class="subbar-val-btn" id="subbarOpenPopoverBtn" title="More eraser options">${width}px ▾</button>
      `;

      this.subBarElement.querySelectorAll<HTMLElement>('[data-eraser-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.dataset.eraserMode as EraserMode;
          this.inkEngine.setEraserMode(nextMode);
          this.renderSubBar();
          this.onPreferencesChange?.();
        });
      });

      this.subBarElement.querySelectorAll<HTMLElement>('[data-size]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sz = parseInt(btn.dataset.size || '24', 10);
          this.inkEngine.setWidth(sz);
          this.renderSubBar();
          this.onPreferencesChange?.();
        });
      });

      const moreBtn = this.subBarElement.querySelector('#subbarOpenPopoverBtn') as HTMLElement | null;
      moreBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openEraserPopover(moreBtn);
      });
      return;
    }

    const isHighlighter = this.activeTool === 'highlighter';
    const isShape = this.activeTool === 'shape';
    const settings = this.inkEngine.getBrushSettings();
    const presets = (isHighlighter ? HIGHLIGHTER_PRESET_COLORS : PEN_PRESET_COLORS).slice(0, 6);
    const sizePresets = isHighlighter ? [14, 24, 38] : [2, 4, 8];
    const shapeKind = this.inkEngine.getShapeKind();

    this.subBarElement.innerHTML = `
      ${
        isShape
          ? `
        <div class="subbar-seg" role="group" aria-label="Shape type">
          ${(['line', 'arrow', 'rect', 'ellipse'] as ShapeKind[])
            .map(
              (k) => `
            <button type="button" class="subbar-icon-btn ${shapeKind === k ? 'active' : ''}" data-shape-kind="${k}" title="${k.charAt(0).toUpperCase() + k.slice(1)} (Hold Shift to constrain)">
              ${getShapeIconSvg(k, 13)}
            </button>
          `
            )
            .join('')}
        </div>
        <div class="subbar-sep"></div>
      `
          : ''
      }
      <div class="subbar-swatches" role="group" aria-label="Quick colors (keys 1-6)">
        ${presets
          .map(
            (c, i) => `
          <button type="button" class="subbar-dot ${settings.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}" data-quick-color="${c}" style="background: ${c};" title="${c} (Key ${i + 1})" aria-label="Color ${c}"></button>
        `
          )
          .join('')}
      </div>
      <div class="subbar-sep"></div>
      <div class="subbar-seg" role="group" aria-label="Stroke size presets">
        ${sizePresets
          .map(
            (sz, i) => `
          <button type="button" class="subbar-size-btn ${Math.round(settings.width) === sz ? 'active' : ''}" data-size="${sz}" title="${sz}px">${['S', 'M', 'L'][i]}</button>
        `
          )
          .join('')}
      </div>
      <button type="button" class="subbar-val-btn" id="subbarOpenPopoverBtn" title="Custom color, fine width & opacity slider">${Math.round(settings.width)}px ▾</button>
    `;

    if (isShape) {
      this.subBarElement.querySelectorAll<HTMLElement>('[data-shape-kind]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.shapeKind as ShapeKind;
          this.inkEngine.setShapeKind(kind);
          this.refreshToolIndicators();
          this.onPreferencesChange?.();
        });
      });
    }

    this.subBarElement.querySelectorAll<HTMLElement>('[data-quick-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = btn.dataset.quickColor || '#F5F5F7';
        this.inkEngine.setColor(c);
        this.refreshToolIndicators();
        this.onPreferencesChange?.();
      });
    });

    this.subBarElement.querySelectorAll<HTMLElement>('[data-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sz = parseInt(btn.dataset.size || '4', 10);
        this.inkEngine.setWidth(sz);
        this.renderSubBar();
        this.onPreferencesChange?.();
      });
    });

    const moreBtn = this.subBarElement.querySelector('#subbarOpenPopoverBtn') as HTMLElement | null;
    moreBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openBrushPopover(moreBtn);
    });
  }

  private bindEvents(): void {
    this.hudElement.querySelectorAll('.hud-tool-btn[data-tool]').forEach((el) => {
      el.addEventListener('click', (e) => {
        const tool = (el as HTMLElement).dataset.tool as ToolType;
        if (!tool) return;
        const alreadyActive = this.activeTool === tool;
        this.selectTool(tool);
        if (alreadyActive && tool !== 'select') {
          e.stopPropagation();
          const moreBtn = this.subBarElement.querySelector('#subbarOpenPopoverBtn') as HTMLElement | null;
          if (tool === 'eraser') {
            this.openEraserPopover(moreBtn || (el as HTMLElement));
          } else {
            this.openBrushPopover(moreBtn || (el as HTMLElement));
          }
        }
      });
    });

    this.hudElement.querySelector('#addNoteBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.onAddNote?.();
    });

    this.hudElement.querySelector('#addChecklistBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.onAddChecklist?.();
    });

    const addImageBtn = this.hudElement.querySelector('#addImageBtn');
    const fileInput = this.hudElement.querySelector('#imageFileInput') as HTMLInputElement;
    if (addImageBtn && fileInput) {
      addImageBtn.addEventListener('click', () => {
        this.closeActivePopover();
        fileInput.click();
      });
      fileInput.addEventListener('change', (e) => {
        const files = (e.target as HTMLInputElement).files;
        if (files && files[0] && this.onAddImage) {
          this.onAddImage(files[0]);
          fileInput.value = '';
        }
      });
    }

    const backdropBtn = this.hudElement.querySelector('#backdropBtn') as HTMLElement | null;
    if (backdropBtn) {
      backdropBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openCanvasPopover(backdropBtn);
      });
    }

    this.hudElement.querySelector('#undoBtn')?.addEventListener('click', () => {
      if (this.onUndo) this.onUndo();
      else this.inkEngine.undo();
    });

    this.hudElement.querySelector('#redoBtn')?.addEventListener('click', () => {
      if (this.onRedo) this.onRedo();
      else this.inkEngine.redo();
    });

    this.hudElement.querySelector('#clearBtn')?.addEventListener('click', async () => {
      this.closeActivePopover();
      const confirmed = await showConfirmDialog({
        title: 'Clear Canvas?',
        message: 'Clear everything on the canvas? This removes drawings, images, and notes (undoable via Ctrl+Z).',
        confirmText: 'Clear Everything',
        cancelText: 'Cancel',
        danger: true,
      });
      if (confirmed) {
        if (this.onClear) this.onClear();
        else this.inkEngine.clear();
      }
    });

    this.hudElement.querySelector('#shortcutsHelpBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.onOpenShortcuts?.();
    });

    this.hudElement.querySelector('#exportPngBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.onExportPng?.();
    });

    this.hudElement.querySelector('#toggleModeBtn')?.addEventListener('click', () => this.onToggleMode());
  }

  public getActiveTool(): ToolType {
    return this.activeTool;
  }

  public getPosition(): { x: number; y: number } | null {
    if (this.dockElement.classList.contains('positioned')) {
      const left = parseFloat(this.dockElement.style.left);
      const top = parseFloat(this.dockElement.style.top);
      if (!isNaN(left) && !isNaN(top)) {
        return { x: Math.round(left), y: Math.round(top) };
      }
    }
    return null;
  }

  public setPosition(pos: { x: number; y: number }): void {
    this.dockElement.classList.add('positioned');
    this.dockElement.style.left = `${Math.round(pos.x)}px`;
    this.dockElement.style.top = `${Math.round(pos.y)}px`;
    this.clampPosition();
  }

  public resetPosition(): void {
    this.dockElement.classList.remove('positioned');
    this.dockElement.style.left = '';
    this.dockElement.style.top = '';
    this.onPositionChange?.(null);
  }

  public selectTool(tool: ToolType, silent: boolean = false): void {
    if (this.activeTool !== tool && this.activePopover) {
      this.closeActivePopover();
    }
    this.activeTool = tool;
    this.inkEngine.setTool(tool);
    this.updateActiveToolUI();
    this.renderSubBar();
    this.onToolChange?.(tool);
    if (!silent) {
      this.onPreferencesChange?.();
    }
  }

  private updateActiveToolUI(): void {
    this.hudElement.querySelectorAll<HTMLElement>('.hud-tool-btn[data-tool]').forEach((btn) => {
      const isCurrent = btn.dataset.tool === this.activeTool;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-pressed', String(isCurrent));
    });
  }

  private openEraserPopover(anchorEl: HTMLElement): void {
    this.closeActivePopover();
    const width = this.inkEngine.getEraserWidth();
    const mode = this.inkEngine.getEraserMode();
    const content = document.createElement('div');
    content.className = 'brush-popover-content';
    content.innerHTML = `
      <div class="popover-section">
        <div class="popover-label">Eraser Behavior</div>
        <div class="grid-buttons-row">
          <button type="button" class="btn-chip ${mode === 'partial' ? 'active' : ''}" data-em="partial">Partial Split</button>
          <button type="button" class="btn-chip ${mode === 'stroke' ? 'active' : ''}" data-em="stroke">Whole Stroke</button>
        </div>
      </div>
      <div class="popover-section">
        <div class="slider-header">
          <span class="popover-label">Eraser Diameter</span>
          <span class="slider-val" id="eraserWidthDisplay">${width}px</span>
        </div>
        <div class="slider-row">
          <input type="range" id="eraserWidthSlider" min="6" max="64" value="${width}" aria-label="Eraser size" />
          <div class="width-preview-dot eraser-preview-dot" id="eraserPreviewDot" style="width: ${Math.min(32, Math.max(6, width))}px; height: ${Math.min(32, Math.max(6, width))}px;"></div>
        </div>
      </div>
    `;

    content.querySelectorAll<HTMLElement>('[data-em]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.em as EraserMode;
        this.inkEngine.setEraserMode(next);
        content.querySelectorAll<HTMLElement>('[data-em]').forEach((b) =>
          b.classList.toggle('active', b.dataset.em === next)
        );
        this.renderSubBar();
        this.onPreferencesChange?.();
      });
    });

    const slider = content.querySelector('#eraserWidthSlider') as HTMLInputElement;
    const valDisplay = content.querySelector('#eraserWidthDisplay') as HTMLElement;
    const dot = content.querySelector('#eraserPreviewDot') as HTMLElement;

    if (slider && valDisplay && dot) {
      slider.addEventListener('input', (e) => {
        const val = parseInt((e.target as HTMLInputElement).value, 10);
        this.inkEngine.setWidth(val);
        valDisplay.textContent = `${val}px`;
        const previewPx = Math.min(32, Math.max(6, val));
        dot.style.width = `${previewPx}px`;
        dot.style.height = `${previewPx}px`;
        this.renderSubBar();
        this.onPreferencesChange?.();
      });
    }

    this.activePopover = new Popover({
      anchorEl,
      content,
      ariaLabel: 'Eraser Settings',
      onClose: () => {
        this.activePopover = null;
      },
    });
  }

  private openBrushPopover(anchorEl: HTMLElement): void {
    this.closeActivePopover();

    const isHighlighter = this.activeTool === 'highlighter';
    const isShape = this.activeTool === 'shape';
    const settings = this.inkEngine.getBrushSettings();
    const presets = isHighlighter ? HIGHLIGHTER_PRESET_COLORS : PEN_PRESET_COLORS;
    const title = isHighlighter ? 'Highlighter Color' : isShape ? 'Shape Color' : 'Pen Color';
    const widthLabel = isHighlighter ? 'Highlighter Width' : isShape ? 'Stroke Weight' : 'Stroke Width';
    const content = document.createElement('div');
    content.className = 'brush-popover-content';

    content.innerHTML = `
      <div class="popover-section">
        <div class="popover-label">${title}</div>
        <div class="swatches-grid">
          ${presets
            .map(
              (c) => `
            <button type="button" class="color-swatch ${settings.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}" 
                    data-color="${c}" 
                    style="background-color: ${c};"
                    aria-label="Color ${c}"></button>
          `
            )
            .join('')}
          <label class="color-picker-btn" title="Custom Hex Color">
            <input type="color" id="customColorInput" value="${escapeAttr(settings.color)}" aria-label="Custom color picker" />
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </label>
        </div>
      </div>

      <div class="popover-section">
        <div class="slider-header">
          <span class="popover-label">${widthLabel}</span>
          <span class="slider-val" id="widthValDisplay">${settings.width}px</span>
        </div>
        <div class="slider-row">
          <input type="range" id="widthSlider" min="1" max="64" value="${settings.width}" aria-label="${widthLabel}" />
          <div class="width-preview-dot" id="widthPreviewDot" style="width: ${Math.min(24, Math.max(4, settings.width))}px; height: ${Math.min(24, Math.max(4, settings.width))}px; background-color: ${escapeAttr(settings.color)}; opacity: ${settings.opacity};"></div>
        </div>
      </div>

      <div class="popover-section">
        <div class="slider-header">
          <span class="popover-label">Opacity</span>
          <span class="slider-val" id="opacityValDisplay">${Math.round(settings.opacity * 100)}%</span>
        </div>
        <input type="range" id="opacitySlider" min="5" max="100" value="${Math.round(settings.opacity * 100)}" aria-label="Opacity" />
      </div>
    `;

    const widthPreviewDot = content.querySelector('#widthPreviewDot') as HTMLElement;
    const customColorInput = content.querySelector('#customColorInput') as HTMLInputElement;

    const syncSelectedSwatch = (selectedColor: string) => {
      const lower = selectedColor.toLowerCase();
      content.querySelectorAll<HTMLElement>('[data-color]').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.color || '').toLowerCase() === lower);
      });
      if (widthPreviewDot) widthPreviewDot.style.backgroundColor = selectedColor;
      if (customColorInput && /^#[0-9a-f]{6}$/i.test(selectedColor)) {
        customColorInput.value = selectedColor;
      }
      this.refreshToolIndicators();
    };

    content.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const color = (btn as HTMLElement).dataset.color || (isHighlighter ? '#FFE600' : '#F5F5F7');
        this.inkEngine.setColor(color);
        syncSelectedSwatch(color);
        this.onPreferencesChange?.();
      });
    });

    if (customColorInput) {
      customColorInput.addEventListener('input', (e) => {
        const color = (e.target as HTMLInputElement).value;
        this.inkEngine.setColor(color);
        syncSelectedSwatch(color);
        this.onPreferencesChange?.();
      });
    }

    const widthSlider = content.querySelector('#widthSlider') as HTMLInputElement;
    const widthValDisplay = content.querySelector('#widthValDisplay') as HTMLElement;

    if (widthSlider && widthValDisplay && widthPreviewDot) {
      widthSlider.addEventListener('input', (e) => {
        const val = parseInt((e.target as HTMLInputElement).value, 10);
        this.inkEngine.setWidth(val);
        widthValDisplay.textContent = `${val}px`;
        widthPreviewDot.style.width = `${Math.min(24, Math.max(4, val))}px`;
        widthPreviewDot.style.height = `${Math.min(24, Math.max(4, val))}px`;
        this.renderSubBar();
        this.onPreferencesChange?.();
      });
    }

    const opacitySlider = content.querySelector('#opacitySlider') as HTMLInputElement;
    const opacityValDisplay = content.querySelector('#opacityValDisplay') as HTMLElement;

    if (opacitySlider && opacityValDisplay) {
      opacitySlider.addEventListener('input', (e) => {
        const val = parseInt((e.target as HTMLInputElement).value, 10);
        this.inkEngine.setOpacity(val / 100);
        opacityValDisplay.textContent = `${val}%`;
        if (widthPreviewDot) widthPreviewDot.style.opacity = `${val / 100}`;
        this.onPreferencesChange?.();
      });
    }

    this.activePopover = new Popover({
      anchorEl,
      content,
      ariaLabel: isHighlighter ? 'Highlighter Settings' : isShape ? 'Shape Settings' : 'Pen Settings',
      onClose: () => {
        this.activePopover = null;
      },
    });
  }

  private openCanvasPopover(anchorEl: HTMLElement): void {
    this.closeActivePopover();

    const getBackdrop = (): BackdropSchema =>
      this.backdropRenderer ? this.backdropRenderer.getBackdrop() : { type: 'solid', solid: { color: '#18191C' } };

    const content = document.createElement('div');
    content.className = 'canvas-popover-content';

    const buildImageSectionHtml = (cur: BackdropSchema): string => {
      const isImage = cur.type === 'image';
      const imageFitMode = cur.image?.fitMode || 'cover';
      const imagePreviewSrc =
        (cur.image?.assetHash ? getAssetBlobUrl(cur.image.assetHash) : null) || cur.image?.dataUrl || '';

      if (isImage && imagePreviewSrc) {
        return `
          <div class="canvas-image-active-card">
            <div class="canvas-image-row">
              <img class="canvas-image-thumbnail" src="${escapeAttr(imagePreviewSrc)}" alt="Background Preview" />
              <div class="canvas-image-btn-col">
                <button type="button" class="btn-chip" id="changeBgImageBtn" title="Choose a new background image">Change...</button>
                <button type="button" class="btn-chip danger" id="removeBgImageBtn" title="Remove image and return to gradient">Remove</button>
              </div>
            </div>
            <div class="fit-mode-section">
              <div class="fit-mode-title">Fit Mode</div>
              <div class="fit-mode-row">
                <button type="button" class="btn-chip ${imageFitMode === 'cover' ? 'active' : ''}" data-fit="cover">Cover</button>
                <button type="button" class="btn-chip ${imageFitMode === 'contain' ? 'active' : ''}" data-fit="contain">Contain</button>
                <button type="button" class="btn-chip ${imageFitMode === 'center' ? 'active' : ''}" data-fit="center">Center</button>
                <button type="button" class="btn-chip ${imageFitMode === 'tile' ? 'active' : ''}" data-fit="tile">Tile</button>
              </div>
            </div>
          </div>
        `;
      }
      return `
        <button type="button" class="canvas-image-upload-card" id="uploadBgImageBtn" title="Set a custom wallpaper photo as your canvas background">
          <span class="upload-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <circle cx="8.5" cy="8.5" r="1.5"/>
              <polyline points="21 15 16 10 5 21"/>
            </svg>
          </span>
          <div class="upload-info">
            <span class="upload-main-text">Upload Custom Image...</span>
            <span class="upload-sub-text">PNG, JPG, or WebP wallpaper</span>
          </div>
        </button>
      `;
    };

    const initialBackdrop = getBackdrop();
    const curTheme = this.initialSettings?.theme || 'dark';
    const curSpacing = Math.round(initialBackdrop.overlay?.spacing || 32);
    const curOvOpacity = Math.round((initialBackdrop.overlay?.opacity ?? 0.15) * 100);
    const curSnap = !!initialBackdrop.overlay?.snapToGrid;
    const curPalm = this.inkEngine.getPalmRejection();
    const primaryVal = this.initialSettings?.hotkey || 'F8';
    const secondaryVal = this.initialSettings?.hotkeySecondary ?? '';

    content.innerHTML = `
      <div class="popover-section">
        <div class="popover-label">Color &amp; Gradient Presets</div>
        <div class="canvas-preset-grid">
          <button type="button" class="canvas-preset-card" data-preset="gradient-dark" title="Obsidian">
            <span class="canvas-preset-preview" style="background: linear-gradient(135deg, #18191C, #282A2E);"></span>
            <span class="canvas-preset-name">Obsidian</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="gradient-blue" title="Deep Azure">
            <span class="canvas-preset-preview" style="background: linear-gradient(135deg, #0F172A, #1E293B, #0F3854);"></span>
            <span class="canvas-preset-name">Azure</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="gradient-sunset" title="Twilight Studio">
            <span class="canvas-preset-preview" style="background: linear-gradient(135deg, #1F1D2B, #3B2A4A, #1A1A2E);"></span>
            <span class="canvas-preset-name">Twilight</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="solid-dark" title="Charcoal Solid">
            <span class="canvas-preset-preview" style="background: #1E1F22;"></span>
            <span class="canvas-preset-name">Charcoal</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="solid-black" title="Pure Black">
            <span class="canvas-preset-preview" style="background: #000000; border: 1px solid #333;"></span>
            <span class="canvas-preset-name">Black</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="solid-paper" title="Warm Paper">
            <span class="canvas-preset-preview" style="background: #F4F1EA;"></span>
            <span class="canvas-preset-name">Paper</span>
          </button>
          <button type="button" class="canvas-preset-card" data-preset="solid-white" title="Pure White">
            <span class="canvas-preset-preview" style="background: #FFFFFF; border: 1px solid #ddd;"></span>
            <span class="canvas-preset-name">White</span>
          </button>
          <label class="canvas-preset-card custom-color-picker" title="Pick Custom Solid Color">
            <span class="canvas-preset-preview custom-swatch-icon" id="customColorPreview" style="background: #2A2D34;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>
            </span>
            <input type="color" id="customCanvasColorInput" value="#1E1F22" aria-label="Pick custom solid background color" />
            <span class="canvas-preset-name">Custom</span>
          </label>
        </div>
      </div>

      <div class="popover-section">
        <div class="popover-label">Image Background</div>
        <div id="canvasImageSection">${buildImageSectionHtml(initialBackdrop)}</div>
        <input type="file" id="canvasBgFileInput" accept="image/png,image/jpeg,image/jpg,image/webp,image/bmp" style="display:none;" />
      </div>

      <div class="popover-section">
        <div class="popover-label">Grid &amp; Alignment</div>
        <div class="grid-buttons-row">
          <button type="button" class="btn-chip" data-overlay="none">None</button>
          <button type="button" class="btn-chip" data-overlay="dots">Dots</button>
          <button type="button" class="btn-chip" data-overlay="grid">Grid</button>
        </div>
        <div class="overlay-extra-controls" id="overlayExtraControls">
          <div class="grid-buttons-row" style="margin-top: 6px;">
            ${[16, 24, 32, 48]
              .map(
                (sp) => `
              <button type="button" class="btn-chip ${curSpacing === sp ? 'active' : ''}" data-spacing="${sp}">${sp}px</button>
            `
              )
              .join('')}
          </div>
          <div class="slider-row" style="margin-top: 6px;">
            <span class="hotkey-setting-label" style="min-width: 48px;">Opacity</span>
            <input type="range" id="gridOpacitySlider" min="5" max="50" value="${curOvOpacity}" aria-label="Overlay opacity" />
            <span class="slider-val" id="gridOpacityVal">${curOvOpacity}%</span>
          </div>
          <label class="toggle-check-row">
            <input type="checkbox" id="snapToGridCheck" ${curSnap ? 'checked' : ''} />
            <span>Snap notes, shapes &amp; images to grid</span>
          </label>
        </div>
      </div>

      <div class="popover-section">
        <div class="popover-label">UI Theme &amp; Pen Input</div>
        <div class="grid-buttons-row">
          <button type="button" class="btn-chip ${curTheme === 'dark' ? 'active' : ''}" data-ui-theme="dark">Dark</button>
          <button type="button" class="btn-chip ${curTheme === 'light' ? 'active' : ''}" data-ui-theme="light">Light</button>
          <button type="button" class="btn-chip ${curTheme === 'auto' ? 'active' : ''}" data-ui-theme="auto">System</button>
        </div>
        <label class="toggle-check-row" style="margin-top: 4px;">
          <input type="checkbox" id="palmRejectionCheck" ${curPalm ? 'checked' : ''} />
          <span>Pen-only drawing (ignore touch palms)</span>
        </label>
      </div>

      <div class="popover-section">
        <div class="popover-label">Global Shortcuts (Click &amp; Press Keys)</div>
        <div class="hotkey-settings-group">
          <div class="hotkey-setting-row">
            <label class="hotkey-setting-label" for="primaryHotkeyInput">Primary:</label>
            <input type="text" id="primaryHotkeyInput" class="hotkey-input" value="${escapeAttr(primaryVal)}" placeholder="Press keys (e.g. F8)" />
          </div>
          <div class="hotkey-setting-row">
            <label class="hotkey-setting-label" for="secondaryHotkeyInput">Secondary:</label>
            <div class="hotkey-input-wrap">
              <input type="text" id="secondaryHotkeyInput" class="hotkey-input" value="${escapeAttr(secondaryVal)}" placeholder="Optional (e.g. Ctrl+Alt+D)" />
              <button type="button" class="hotkey-clear-btn" id="clearSecondaryHotkeyBtn" title="Clear secondary shortcut" aria-label="Clear secondary shortcut">×</button>
            </div>
          </div>
          <div style="display:flex; gap:6px; margin-top:4px;">
            <button type="button" class="btn-chip" id="saveHotkeysBtn" style="flex:1; padding: 5px 8px;">Save Shortcuts</button>
            <button type="button" class="btn-chip" id="resetF8HotkeyBtn" style="padding: 5px 10px;" title="Reset primary toggle shortcut to F8">Reset F8</button>
          </div>
        </div>
      </div>

      <div class="popover-divider"></div>

      <div class="popover-footer-actions">
        <button type="button" class="wizard-link-btn" id="openWizardBtn" title="Open Setup Wizard">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          <span>Setup Wizard</span>
        </button>
        <button type="button" class="wizard-link-btn" id="resetHudPosBtn" title="Re-center floating toolbar">
          <span>Reset HUD</span>
        </button>
      </div>
    `;

    const fileInput = content.querySelector('#canvasBgFileInput') as HTMLInputElement;
    const imageSection = content.querySelector('#canvasImageSection') as HTMLElement;
    const overlayExtra = content.querySelector('#overlayExtraControls') as HTMLElement;

    const syncCanvasUIState = () => {
      const cur = getBackdrop();
      const isGrad = cur.type === 'gradient';
      const isSolid = cur.type === 'solid';
      const firstStop = cur.gradient?.stops?.[0]?.color?.toLowerCase();
      const solidColor = cur.solid?.color?.toLowerCase();
      const overlayKind = cur.overlay?.kind || 'none';

      const presetMatch = (preset: string): boolean => {
        if (preset === 'gradient-dark') return isGrad && firstStop === '#18191c';
        if (preset === 'gradient-blue') return isGrad && firstStop === '#0f172a';
        if (preset === 'gradient-sunset') return isGrad && firstStop === '#1f1d2b';
        if (preset === 'solid-dark') return isSolid && solidColor === '#1e1f22';
        if (preset === 'solid-black') return isSolid && solidColor === '#000000';
        if (preset === 'solid-paper') return isSolid && solidColor === '#f4f1ea';
        if (preset === 'solid-white') return isSolid && solidColor === '#ffffff';
        return false;
      };

      content.querySelectorAll<HTMLElement>('[data-preset]').forEach((card) => {
        card.classList.toggle('active', presetMatch(card.dataset.preset || ''));
      });

      const customPreview = content.querySelector('#customColorPreview') as HTMLElement | null;
      const customInput = content.querySelector('#customCanvasColorInput') as HTMLInputElement | null;
      if (customPreview) {
        customPreview.style.background = isSolid && solidColor ? solidColor : '#2A2D34';
      }
      if (customInput && isSolid && solidColor?.startsWith('#')) {
        customInput.value = solidColor;
      }

      content.querySelectorAll<HTMLElement>('[data-overlay]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.overlay === overlayKind);
      });

      if (overlayExtra) {
        overlayExtra.classList.toggle('hidden', overlayKind === 'none');
      }
      const sp = Math.round(cur.overlay?.spacing || 32);
      content.querySelectorAll<HTMLElement>('[data-spacing]').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.spacing) === sp);
      });
    };

    const applyBackdropChange = (updated: BackdropSchema) => {
      this.backdropRenderer?.setBackdrop(updated);
      this.onUpdateBackdrop?.(updated);
    };

    const bindImageSectionEvents = () => {
      const triggerFileInput = () => fileInput?.click();
      imageSection.querySelector('#uploadBgImageBtn')?.addEventListener('click', triggerFileInput);
      imageSection.querySelector('#changeBgImageBtn')?.addEventListener('click', triggerFileInput);
      imageSection.querySelector('#removeBgImageBtn')?.addEventListener('click', () => {
        const cur = getBackdrop();
        const updated: BackdropSchema = {
          ...cur,
          type: 'gradient',
          gradient: {
            kind: 'linear',
            angleDegrees: 135,
            stops: [
              { offset: 0, color: '#18191C' },
              { offset: 1, color: '#282A2E' },
            ],
          },
        };
        delete updated.image;
        applyBackdropChange(updated);
        imageSection.innerHTML = buildImageSectionHtml(updated);
        bindImageSectionEvents();
        syncCanvasUIState();
        this.activePopover?.reposition();
      });

      imageSection.querySelectorAll<HTMLElement>('[data-fit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const fit = btn.dataset.fit as 'cover' | 'contain' | 'tile' | 'center';
          const cur = getBackdrop();
          if (cur.image) {
            const updated: BackdropSchema = {
              ...cur,
              type: 'image',
              image: { ...cur.image, fitMode: fit },
            };
            applyBackdropChange(updated);
            imageSection.querySelectorAll<HTMLElement>('[data-fit]').forEach((b) => {
              b.classList.toggle('active', b.dataset.fit === fit);
            });
          }
        });
      });
    };

    content.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = (btn as HTMLElement).dataset.preset;
        const cur = getBackdrop();
        const updated: BackdropSchema = { ...cur };
        delete updated.image;

        if (preset === 'gradient-dark') {
          updated.type = 'gradient';
          updated.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#18191C' }, { offset: 1, color: '#282A2E' }],
          };
        } else if (preset === 'gradient-blue') {
          updated.type = 'gradient';
          updated.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#0F172A' }, { offset: 0.5, color: '#1E293B' }, { offset: 1, color: '#0F3854' }],
          };
        } else if (preset === 'gradient-sunset') {
          updated.type = 'gradient';
          updated.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#1F1D2B' }, { offset: 0.5, color: '#3B2A4A' }, { offset: 1, color: '#1A1A2E' }],
          };
        } else if (preset === 'solid-dark') {
          updated.type = 'solid';
          updated.solid = { color: '#1E1F22' };
        } else if (preset === 'solid-black') {
          updated.type = 'solid';
          updated.solid = { color: '#000000' };
        } else if (preset === 'solid-paper') {
          updated.type = 'solid';
          updated.solid = { color: '#F4F1EA' };
        } else if (preset === 'solid-white') {
          updated.type = 'solid';
          updated.solid = { color: '#FFFFFF' };
        }

        applyBackdropChange(updated);
        if (cur.type === 'image') {
          imageSection.innerHTML = buildImageSectionHtml(updated);
          bindImageSectionEvents();
          this.activePopover?.reposition();
        }
        syncCanvasUIState();
      });
    });

    const customColorInput = content.querySelector('#customCanvasColorInput') as HTMLInputElement | null;
    customColorInput?.addEventListener('input', (e) => {
      const color = (e.target as HTMLInputElement).value;
      const cur = getBackdrop();
      const updated: BackdropSchema = { ...cur, type: 'solid', solid: { color } };
      delete updated.image;
      applyBackdropChange(updated);
      if (cur.type === 'image') {
        imageSection.innerHTML = buildImageSectionHtml(updated);
        bindImageSectionEvents();
      }
      syncCanvasUIState();
    });

    fileInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        const dataUrl = ev.target?.result as string;
        if (!dataUrl) return;
        let localFilePath: string | undefined;
        let assetHash: string | undefined;
        try {
          const res = await importImage(dataUrl, file.type || 'image/png');
          localFilePath = res.localFilePath;
          assetHash = res.assetHash;
          if (assetHash) {
            await loadAssetImage(assetHash, file.type || 'image/png');
          }
        } catch (err) {
          console.warn('Backend image asset persistence fallback:', err);
        }
        const cur = getBackdrop();
        const updated: BackdropSchema = {
          ...cur,
          type: 'image',
          image: {
            localFilePath,
            assetHash,
            dataUrl: assetHash ? undefined : dataUrl,
            fitMode: cur.image?.fitMode || 'cover',
          },
        };
        applyBackdropChange(updated);
        imageSection.innerHTML = buildImageSectionHtml(updated);
        bindImageSectionEvents();
        syncCanvasUIState();
        this.activePopover?.reposition();
      };
      reader.readAsDataURL(file);
    });

    content.querySelectorAll('[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = (btn as HTMLElement).dataset.overlay as 'none' | 'dots' | 'grid';
        const cur = getBackdrop();
        const updated: BackdropSchema = {
          ...cur,
          overlay: {
            kind,
            spacing: cur.overlay?.spacing || 32,
            opacity: kind === 'none' ? 0 : (cur.overlay?.opacity && cur.overlay.opacity > 0 ? cur.overlay.opacity : 0.15),
            snapToGrid: !!cur.overlay?.snapToGrid,
          },
        };
        applyBackdropChange(updated);
        syncCanvasUIState();
        this.activePopover?.reposition();
      });
    });

    content.querySelectorAll<HTMLElement>('[data-spacing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = Number(btn.dataset.spacing || '32');
        const cur = getBackdrop();
        if (!cur.overlay) return;
        applyBackdropChange({ ...cur, overlay: { ...cur.overlay, spacing: sp } });
        syncCanvasUIState();
      });
    });

    const gridOpacitySlider = content.querySelector('#gridOpacitySlider') as HTMLInputElement | null;
    const gridOpacityVal = content.querySelector('#gridOpacityVal') as HTMLElement | null;
    gridOpacitySlider?.addEventListener('input', () => {
      const pct = parseInt(gridOpacitySlider.value, 10);
      if (gridOpacityVal) gridOpacityVal.textContent = `${pct}%`;
      const cur = getBackdrop();
      if (!cur.overlay) return;
      applyBackdropChange({ ...cur, overlay: { ...cur.overlay, opacity: pct / 100 } });
    });

    const snapCheck = content.querySelector('#snapToGridCheck') as HTMLInputElement | null;
    snapCheck?.addEventListener('change', () => {
      const cur = getBackdrop();
      if (!cur.overlay) return;
      applyBackdropChange({ ...cur, overlay: { ...cur.overlay, snapToGrid: snapCheck.checked } });
    });

    content.querySelectorAll<HTMLElement>('[data-ui-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.uiTheme as 'dark' | 'light' | 'auto';
        this.onUpdateTheme?.(theme);
        content.querySelectorAll<HTMLElement>('[data-ui-theme]').forEach((b) =>
          b.classList.toggle('active', b.dataset.uiTheme === theme)
        );
      });
    });

    const palmCheck = content.querySelector('#palmRejectionCheck') as HTMLInputElement | null;
    palmCheck?.addEventListener('change', () => {
      this.inkEngine.setPalmRejection(palmCheck.checked);
      this.onPreferencesChange?.();
    });

    const saveHotkeysBtn = content.querySelector('#saveHotkeysBtn') as HTMLButtonElement | null;
    const resetF8Btn = content.querySelector('#resetF8HotkeyBtn') as HTMLButtonElement | null;
    const primaryInput = content.querySelector('#primaryHotkeyInput') as HTMLInputElement | null;
    const secondaryInput = content.querySelector('#secondaryHotkeyInput') as HTMLInputElement | null;
    const clearSecBtn = content.querySelector('#clearSecondaryHotkeyBtn') as HTMLButtonElement | null;

    const attachRecorder = (input: HTMLInputElement, allowClearOnBackspace: boolean) => {
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Tab') return;
        if (e.key === 'Escape') {
          input.blur();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          saveHotkeysBtn?.click();
          return;
        }
        if (allowClearOnBackspace && (e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          input.value = '';
          return;
        }
        const combo = formatHotkeyFromKeyEvent(e);
        if (combo) {
          e.preventDefault();
          e.stopPropagation();
          input.value = combo;
        }
      });
    };

    if (primaryInput) attachRecorder(primaryInput, false);
    if (secondaryInput) attachRecorder(secondaryInput, true);
    clearSecBtn?.addEventListener('click', () => {
      if (secondaryInput) {
        secondaryInput.value = '';
        secondaryInput.focus();
      }
    });

    if (saveHotkeysBtn && primaryInput && secondaryInput) {
      saveHotkeysBtn.addEventListener('click', () => {
        const primary = primaryInput.value.trim() || 'F8';
        const secondary = secondaryInput.value.trim();
        primaryInput.value = primary;
        this.onUpdateHotkeys?.(primary, secondary);
      });
    }

    resetF8Btn?.addEventListener('click', () => {
      if (primaryInput) primaryInput.value = 'F8';
      if (secondaryInput) secondaryInput.value = '';
      this.onUpdateHotkeys?.('F8', '');
    });

    content.querySelector('#openWizardBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.onOpenWizard?.();
    });

    content.querySelector('#resetHudPosBtn')?.addEventListener('click', () => {
      this.closeActivePopover();
      this.resetPosition();
    });

    bindImageSectionEvents();
    syncCanvasUIState();

    this.activePopover = new Popover({
      anchorEl,
      content,
      ariaLabel: 'Canvas and Shortcut Settings',
      onClose: () => {
        this.activePopover = null;
      },
    });
  }

  private announcePosition(text: string): void {
    const region = document.getElementById('srLiveRegion');
    if (!region) return;
    region.textContent = text;
    window.setTimeout(() => {
      if (region.textContent === text) region.textContent = '';
    }, 1000);
  }

  private bindDrag(): void {
    const handle = this.hudElement.querySelector('.hud-drag-handle') as HTMLElement;
    if (!handle) return;

    let isDragging = false;
    let startPointerX = 0;
    let startPointerY = 0;
    let startLeft = 0;
    let startTop = 0;

    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.resetPosition();
      this.onPreferencesChange?.();
      this.announcePosition('Toolbar centered');
    });

    handle.addEventListener('keydown', (e: KeyboardEvent) => {
      const step = e.shiftKey ? 32 : 16;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;

      e.preventDefault();
      e.stopPropagation();
      const rect = this.dockElement.getBoundingClientRect();
      this.setPosition({ x: rect.left + dx, y: rect.top + dy });
      const pos = this.getPosition();
      if (pos) this.onPositionChange?.(pos);
      this.onPreferencesChange?.();
      this.announcePosition('Toolbar repositioned');
    });

    const onPointerMove = (e: PointerEvent) => {
      if (!isDragging) return;
      e.preventDefault();

      const deltaX = e.clientX - startPointerX;
      const deltaY = e.clientY - startPointerY;

      const rect = this.dockElement.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);

      const newX = Math.max(8, Math.min(maxX, startLeft + deltaX));
      const newY = Math.max(8, Math.min(maxY, startTop + deltaY));

      this.dockElement.classList.add('positioned');
      this.dockElement.style.left = `${Math.round(newX)}px`;
      this.dockElement.style.top = `${Math.round(newY)}px`;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isDragging) return;
      isDragging = false;

      this.hudElement.classList.remove('dragging');
      document.body.style.userSelect = '';

      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {}

      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const pos = this.getPosition();
      if (pos) this.onPositionChange?.(pos);
      this.onPreferencesChange?.();
    };

    handle.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;

      e.preventDefault();
      e.stopPropagation();

      isDragging = true;
      startPointerX = e.clientX;
      startPointerY = e.clientY;

      const rect = this.dockElement.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;

      this.dockElement.classList.add('positioned');
      this.dockElement.style.left = `${Math.round(startLeft)}px`;
      this.dockElement.style.top = `${Math.round(startTop)}px`;

      this.hudElement.classList.add('dragging');
      document.body.style.userSelect = 'none';

      try {
        handle.setPointerCapture(e.pointerId);
      } catch {}

      this.closeActivePopover();

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    });
  }

  public clampPosition(): void {
    if (this.dockElement.classList.contains('positioned')) {
      const rect = this.dockElement.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);
      const curLeft = parseFloat(this.dockElement.style.left) || rect.left;
      const curTop = parseFloat(this.dockElement.style.top) || rect.top;
      const clampedX = Math.max(8, Math.min(maxX, curLeft));
      const clampedY = Math.max(8, Math.min(maxY, curTop));
      this.dockElement.style.left = `${Math.round(clampedX)}px`;
      this.dockElement.style.top = `${Math.round(clampedY)}px`;
    }
  }
}
