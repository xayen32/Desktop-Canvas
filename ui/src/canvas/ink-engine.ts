import {
  BrushSettings,
  buildQuadFromBounds,
  computeStrokeOutline,
  createShapePath2D,
  createStrokePath2D,
  EraserMode,
  generateUUID,
  getStrokeHitSegments,
  renderOutlineOnCanvas,
  renderStrokeOnContext,
  ShapeKind,
  StrokeElement,
  StrokePoint,
  ToolType,
} from './stroke';

export interface InkEngineOptions {
  canvas: HTMLCanvasElement;
  onStrokeChange?: (strokes: StrokeElement[]) => void;
  onSaveUndo?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  getSnapSpacing?: () => number;
}

export class InkingEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cacheCanvas: HTMLCanvasElement;
  private cacheCtx: CanvasRenderingContext2D;
  private cursorEl: HTMLDivElement;
  private isCacheDirty: boolean = true;
  private pathCache: WeakMap<StrokeElement, Path2D> = new WeakMap();
  private rafPending: boolean = false;

  private strokes: StrokeElement[] = [];
  private undoStack: StrokeElement[][] = [];
  private redoStack: StrokeElement[][] = [];
  private currentStroke: StrokePoint[] | null = null;
  private shapeOrigin: { x: number; y: number } | null = null;
  private activePointerId: number | null = null;
  private activeStrokeMeta: {
    tool: 'pen' | 'highlighter' | 'shape';
    shape?: ShapeKind;
    color: string;
    width: number;
    opacity: number;
    blendMode: 'normal' | 'multiply';
  } | null = null;
  private isDrawing: boolean = false;
  private isStylusErasing: boolean = false;
  private lastEraserPoint: { x: number; y: number } | null = null;
  private hasErasedInDrag: boolean = false;
  private enabled: boolean = false;

  private palmRejection: boolean = false;
  private lastPenActiveTime: number = 0;
  private lastCursorPos: { x: number; y: number } | null = null;
  private getSnapSpacing?: () => number;

  private penSettings = {
    color: '#F5F5F7',
    width: 4,
    opacity: 1.0,
  };

  private highlighterSettings = {
    color: '#FFE600',
    width: 24,
    opacity: 0.4,
  };

  private eraserSettings: { width: number; mode: EraserMode } = {
    width: 24,
    mode: 'partial',
  };

  private shapeKind: ShapeKind = 'arrow';

  private brushSettings: BrushSettings = {
    tool: 'pen',
    color: '#F5F5F7',
    width: 4,
    opacity: 1.0,
  };

  private onStrokeChange?: (strokes: StrokeElement[]) => void;
  private onSaveUndo?: () => void;
  private onUndo?: () => void;
  private onRedo?: () => void;

  constructor(options: InkEngineOptions) {
    this.canvas = options.canvas;
    const context = this.canvas.getContext('2d', { alpha: true });
    if (!context) {
      throw new Error('Failed to get 2D context from ink canvas');
    }
    this.ctx = context;

    this.cacheCanvas = document.createElement('canvas');
    const cacheContext = this.cacheCanvas.getContext('2d', { alpha: true });
    if (!cacheContext) {
      throw new Error('Failed to get 2D context for offscreen ink cache');
    }
    this.cacheCtx = cacheContext;

    this.onStrokeChange = options.onStrokeChange;
    this.onSaveUndo = options.onSaveUndo;
    this.onUndo = options.onUndo;
    this.onRedo = options.onRedo;
    this.getSnapSpacing = options.getSnapSpacing;

    this.cursorEl = document.createElement('div');
    this.cursorEl.id = 'inkBrushCursor';
    this.cursorEl.className = 'ink-brush-cursor';
    this.cursorEl.setAttribute('aria-hidden', 'true');
    const host = this.canvas.parentElement || document.body;
    host.appendChild(this.cursorEl);

    this.bindEvents();
  }

  public setUndoRedoHandlers(handlers: { onSaveUndo?: () => void; onUndo?: () => void; onRedo?: () => void }): void {
    if (handlers.onSaveUndo !== undefined) this.onSaveUndo = handlers.onSaveUndo;
    if (handlers.onUndo !== undefined) this.onUndo = handlers.onUndo;
    if (handlers.onRedo !== undefined) this.onRedo = handlers.onRedo;
  }

  public getPenPreferences() {
    return { ...this.penSettings };
  }

  public getHighlighterPreferences() {
    return { ...this.highlighterSettings };
  }

  public getEraserWidth(): number {
    return this.eraserSettings.width;
  }

  public getEraserMode(): EraserMode {
    return this.eraserSettings.mode;
  }

  public setEraserMode(mode: EraserMode): void {
    this.eraserSettings.mode = mode;
    this.updateCursor();
  }

  public getShapeKind(): ShapeKind {
    return this.shapeKind;
  }

  public setShapeKind(kind: ShapeKind): void {
    this.shapeKind = kind;
    this.updateCursor();
  }

  public getPalmRejection(): boolean {
    return this.palmRejection;
  }

  public setPalmRejection(enabled: boolean): void {
    this.palmRejection = enabled;
  }

  public setPreferences(prefs: {
    pen?: { color: string; width: number; opacity: number };
    highlighter?: { color: string; width: number; opacity: number };
    eraserWidth?: number;
    eraserMode?: EraserMode;
    lastShape?: ShapeKind;
    palmRejection?: boolean;
  }): void {
    if (prefs.pen) {
      this.penSettings = { ...this.penSettings, ...prefs.pen };
      if (this.brushSettings.tool === 'pen' || this.brushSettings.tool === 'shape') {
        this.brushSettings.color = this.penSettings.color;
        this.brushSettings.width = this.penSettings.width;
        this.brushSettings.opacity = this.penSettings.opacity;
      }
    }
    if (prefs.highlighter) {
      this.highlighterSettings = { ...this.highlighterSettings, ...prefs.highlighter };
      if (this.brushSettings.tool === 'highlighter') {
        this.brushSettings.color = this.highlighterSettings.color;
        this.brushSettings.width = this.highlighterSettings.width;
        this.brushSettings.opacity = this.highlighterSettings.opacity;
      }
    }
    if (prefs.eraserWidth !== undefined) {
      this.eraserSettings.width = prefs.eraserWidth;
      if (this.brushSettings.tool === 'eraser') {
        this.brushSettings.width = prefs.eraserWidth;
      }
    }
    if (prefs.eraserMode) {
      this.eraserSettings.mode = prefs.eraserMode;
    }
    if (prefs.lastShape) {
      this.shapeKind = prefs.lastShape;
    }
    if (prefs.palmRejection !== undefined) {
      this.palmRejection = prefs.palmRejection;
    }
    this.updateCursor();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.canvas.style.pointerEvents = this.brushSettings.tool === 'select' ? 'none' : 'auto';
      this.updateCursor();
    } else {
      this.canvas.style.pointerEvents = 'none';
      this.hidePrecisionCursor();
      this.cancelActiveStroke();
    }
  }

  public cancelActiveStroke(): void {
    this.currentStroke = null;
    this.shapeOrigin = null;
    this.activeStrokeMeta = null;
    this.activePointerId = null;
    this.isDrawing = false;
    this.isStylusErasing = false;
    this.lastEraserPoint = null;
    this.hasErasedInDrag = false;
    this.rafPending = false;
    this.redrawAll();
  }

  public setTool(tool: ToolType): void {
    if (this.isDrawing) {
      this.commitCurrentStroke();
    }
    this.brushSettings.tool = tool;
    if (tool === 'pen' || tool === 'shape') {
      this.brushSettings.color = this.penSettings.color;
      this.brushSettings.width = this.penSettings.width;
      this.brushSettings.opacity = this.penSettings.opacity;
    } else if (tool === 'highlighter') {
      this.brushSettings.color = this.highlighterSettings.color;
      this.brushSettings.width = this.highlighterSettings.width;
      this.brushSettings.opacity = this.highlighterSettings.opacity;
    } else if (tool === 'eraser') {
      this.brushSettings.width = this.eraserSettings.width;
    }
    if (this.enabled) {
      this.canvas.style.pointerEvents = tool === 'select' ? 'none' : 'auto';
    }
    this.updateCursor();
  }

  public setColor(color: string): void {
    this.brushSettings.color = color;
    if (this.brushSettings.tool === 'highlighter') {
      this.highlighterSettings.color = color;
    } else {
      this.penSettings.color = color;
    }
    this.updateCursor();
  }

  public setWidth(width: number): void {
    const w = Math.max(1, Math.min(64, width));
    this.brushSettings.width = w;
    if (this.brushSettings.tool === 'highlighter') {
      this.highlighterSettings.width = w;
    } else if (this.brushSettings.tool === 'eraser') {
      this.eraserSettings.width = w;
    } else {
      this.penSettings.width = w;
    }
    this.updateCursor();
  }

  private hidePrecisionCursor(): void {
    this.cursorEl.style.display = 'none';
    if (this.brushSettings.tool === 'select' || !this.enabled) {
      this.canvas.style.cursor = 'default';
    } else {
      this.canvas.style.cursor = 'crosshair';
    }
  }

  private positionPrecisionCursor(clientX: number, clientY: number): void {
    this.lastCursorPos = { x: clientX, y: clientY };
    if (!this.enabled || this.brushSettings.tool === 'select') {
      this.hidePrecisionCursor();
      return;
    }
    if (!this.isDrawing) {
      const wizHidden = document.getElementById('wizardContainer')?.classList.contains('hidden') ?? true;
      if (!wizHidden || document.querySelector('.hud-popover, .canvas-context-menu:popover-open, dialog[open]')) {
        this.hidePrecisionCursor();
        return;
      }
      const elAtPoint = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      if (
        elAtPoint &&
        (elAtPoint.closest('#hudContainer') ||
          elAtPoint.closest('#topBarControls') ||
          elAtPoint.closest('.transform-gizmo') ||
          elAtPoint.closest('.hud-popover'))
      ) {
        this.hidePrecisionCursor();
        return;
      }
    }

    this.cursorEl.style.display = 'flex';
    this.cursorEl.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) translate(-50%, -50%)`;
    this.canvas.style.cursor = 'none';
  }

  public updateCursor(): void {
    if (!this.enabled || this.brushSettings.tool === 'select') {
      this.hidePrecisionCursor();
      return;
    }

    this.cursorEl.dataset.tool = this.brushSettings.tool;
    if (this.brushSettings.tool === 'eraser') {
      const dia = Math.max(12, Math.min(68, Math.round(this.eraserSettings.width)));
      this.cursorEl.style.width = `${dia}px`;
      this.cursorEl.style.height = `${dia}px`;
      this.cursorEl.style.background = 'rgba(255, 255, 255, 0.08)';
      this.cursorEl.style.borderColor = '#FFFFFF';
      this.cursorEl.style.boxShadow = '0 0 0 1.5px rgba(0, 0, 0, 0.72), inset 0 0 0 1px rgba(0, 0, 0, 0.4)';
      this.cursorEl.innerHTML = '<span class="ink-cursor-dot eraser-dot"></span>';
    } else if (this.brushSettings.tool === 'highlighter') {
      const dia = Math.max(10, Math.min(64, Math.round(this.highlighterSettings.width)));
      this.cursorEl.style.width = `${dia}px`;
      this.cursorEl.style.height = `${dia}px`;
      this.cursorEl.style.background = this.highlighterSettings.color;
      this.cursorEl.style.opacity = '0.45';
      this.cursorEl.style.borderColor = 'rgba(255, 255, 255, 0.85)';
      this.cursorEl.style.boxShadow = '0 0 0 1px rgba(0, 0, 0, 0.5)';
      this.cursorEl.innerHTML = '';
    } else if (this.brushSettings.tool === 'shape') {
      this.cursorEl.style.width = '18px';
      this.cursorEl.style.height = '18px';
      this.cursorEl.style.background = 'transparent';
      this.cursorEl.style.opacity = '1';
      this.cursorEl.style.borderColor = 'transparent';
      this.cursorEl.style.boxShadow = 'none';
      const c = this.penSettings.color;
      this.cursorEl.innerHTML = `<svg width="18" height="18" viewBox="0 0 18 18"><path d="M9 1v6M9 11v6M1 9h6M11 9h6" stroke="#000" stroke-opacity="0.7" stroke-width="2.4" stroke-linecap="round"/><path d="M9 1v6M9 11v6M1 9h6M11 9h6" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/><circle cx="9" cy="9" r="2" fill="${c}"/></svg>`;
    } else {
      const dia = Math.max(8, Math.min(64, Math.round(this.penSettings.width + 6)));
      this.cursorEl.style.width = `${dia}px`;
      this.cursorEl.style.height = `${dia}px`;
      this.cursorEl.style.background = 'transparent';
      this.cursorEl.style.opacity = '1';
      this.cursorEl.style.borderColor = 'rgba(255, 255, 255, 0.72)';
      this.cursorEl.style.boxShadow = '0 0 0 1px rgba(0, 0, 0, 0.65)';
      const tipSize = Math.max(3, Math.min(18, this.penSettings.width));
      this.cursorEl.innerHTML = `<span class="ink-cursor-dot" style="width:${tipSize}px;height:${tipSize}px;background:${this.penSettings.color};"></span>`;
    }

    if (this.lastCursorPos) {
      this.positionPrecisionCursor(this.lastCursorPos.x, this.lastCursorPos.y);
    }
  }

  public setOpacity(opacity: number): void {
    const op = Math.max(0.05, Math.min(1.0, opacity));
    this.brushSettings.opacity = op;
    if (this.brushSettings.tool === 'highlighter') {
      this.highlighterSettings.opacity = op;
    } else {
      this.penSettings.opacity = op;
    }
  }

  public getBrushSettings(): BrushSettings {
    return { ...this.brushSettings };
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const physW = Math.floor(width * dpr);
    const physH = Math.floor(height * dpr);

    this.canvas.width = physW;
    this.canvas.height = physH;
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.cacheCanvas.width = physW;
    this.cacheCanvas.height = physH;
    this.cacheCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.isCacheDirty = true;
    this.redrawAll();
  }

  public undo(): void {
    if (this.onUndo) {
      this.onUndo();
      return;
    }
    if (this.undoStack.length === 0) return;
    this.redoStack.push(JSON.parse(JSON.stringify(this.strokes)));
    this.strokes = this.undoStack.pop() || [];
    this.selectedStrokeIds.clear();
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public redo(): void {
    if (this.onRedo) {
      this.onRedo();
      return;
    }
    if (this.redoStack.length === 0) return;
    this.undoStack.push(JSON.parse(JSON.stringify(this.strokes)));
    this.strokes = this.redoStack.pop() || [];
    this.selectedStrokeIds.clear();
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public clear(): void {
    if (this.strokes.length === 0) return;
    this.saveUndoState();
    this.strokes = [];
    this.selectedStrokeIds.clear();
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public getStrokes(): StrokeElement[] {
    return [...this.strokes];
  }

  public setStrokes(strokes: StrokeElement[]): void {
    this.strokes = [...strokes];
    this.isCacheDirty = true;
    this.redrawAll();
  }

  private selectedStrokeIds: Set<string> = new Set();

  public selectStrokes(ids: string[]): void {
    this.selectedStrokeIds = new Set(ids);
    this.isCacheDirty = true;
    this.redrawAll();
  }

  public clearSelection(): void {
    if (this.selectedStrokeIds.size > 0) {
      this.selectedStrokeIds.clear();
      this.isCacheDirty = true;
      this.redrawAll();
    }
  }

  public hasSelection(): boolean {
    return this.selectedStrokeIds.size > 0;
  }

  public getSelectedStrokes(): StrokeElement[] {
    return this.strokes.filter((s) => this.selectedStrokeIds.has(s.id));
  }

  public hitTest(x: number, y: number, tolerance: number = 10): StrokeElement | null {
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const stroke = this.strokes[i];
      if (stroke.points.length === 0) continue;
      const maxDist = Math.max(tolerance, stroke.width / 2 + 6);
      const maxDistSq = maxDist * maxDist;
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        if (Math.hypot(p.x - x, p.y - y) <= maxDist) {
          return stroke;
        }
        continue;
      }
      const segments = getStrokeHitSegments(stroke);
      for (const [p1, p2] of segments) {
        if (this.distToSegmentSquared(x, y, p1.x, p1.y, p2.x, p2.y) <= maxDistSq) {
          return stroke;
        }
      }
    }
    return null;
  }

  public hitTestBox(box: { left: number; top: number; right: number; bottom: number }): StrokeElement[] {
    const matched: StrokeElement[] = [];
    for (const stroke of this.strokes) {
      if (stroke.points.length === 0) continue;
      const r = stroke.width / 2;
      const expanded = {
        left: box.left - r,
        top: box.top - r,
        right: box.right + r,
        bottom: box.bottom + r,
      };
      let inside = false;
      const segments = getStrokeHitSegments(stroke);
      if (segments.length === 0) {
        const p = stroke.points[0];
        inside = p.x >= expanded.left && p.x <= expanded.right && p.y >= expanded.top && p.y <= expanded.bottom;
      } else {
        for (const [p1, p2] of segments) {
          if (
            (p1.x >= expanded.left && p1.x <= expanded.right && p1.y >= expanded.top && p1.y <= expanded.bottom) ||
            this.segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, expanded)
          ) {
            inside = true;
            break;
          }
        }
      }
      if (inside) {
        matched.push(stroke);
      }
    }
    return matched;
  }

  private segmentIntersectsRect(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    rect: { left: number; top: number; right: number; bottom: number }
  ): boolean {
    let t0 = 0;
    let t1 = 1;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const checks: [number, number][] = [
      [-dx, x1 - rect.left],
      [dx, rect.right - x1],
      [-dy, y1 - rect.top],
      [dy, rect.bottom - y1],
    ];
    for (const [p, q] of checks) {
      if (p === 0) {
        if (q < 0) return false;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
      }
    }
    return t0 <= t1;
  }

  public getBoundingBox(targetStrokes?: StrokeElement[]): { x: number; y: number; width: number; height: number } | null {
    const list = targetStrokes || this.getSelectedStrokes();
    if (list.length === 0) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const stroke of list) {
      const pad = stroke.width / 2 + 4;
      const samplePts =
        stroke.tool === 'shape' && stroke.shape === 'ellipse'
          ? getStrokeHitSegments(stroke).flat()
          : stroke.points;
      for (const p of samplePts) {
        if (p.x - pad < minX) minX = p.x - pad;
        if (p.y - pad < minY) minY = p.y - pad;
        if (p.x + pad > maxX) maxX = p.x + pad;
        if (p.y + pad > maxY) maxY = p.y + pad;
      }
    }

    if (!isFinite(minX) || !isFinite(minY)) return null;

    return {
      x: Math.round(minX),
      y: Math.round(minY),
      width: Math.max(20, Math.round(maxX - minX)),
      height: Math.max(20, Math.round(maxY - minY)),
    };
  }

  public moveSelectedStrokes(dx: number, dy: number): void {
    if (this.selectedStrokeIds.size === 0 || (dx === 0 && dy === 0)) return;

    for (const stroke of this.strokes) {
      if (this.selectedStrokeIds.has(stroke.id)) {
        for (const p of stroke.points) {
          p.x += dx;
          p.y += dy;
        }
      }
    }

    this.pathCache = new WeakMap();
    this.isCacheDirty = true;
    this.redrawAll();
  }

  public bringSelectedToFront(): void {
    if (this.selectedStrokeIds.size === 0) return;
    this.saveUndoState();
    const unselected = this.strokes.filter((s) => !this.selectedStrokeIds.has(s.id));
    const selected = this.strokes.filter((s) => this.selectedStrokeIds.has(s.id));
    this.strokes = [...unselected, ...selected];
    this.strokes.forEach((s, i) => { s.zIndex = i + 1; });
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public sendSelectedToBack(): void {
    if (this.selectedStrokeIds.size === 0) return;
    this.saveUndoState();
    const selected = this.strokes.filter((s) => this.selectedStrokeIds.has(s.id));
    const unselected = this.strokes.filter((s) => !this.selectedStrokeIds.has(s.id));
    this.strokes = [...selected, ...unselected];
    this.strokes.forEach((s, i) => { s.zIndex = i + 1; });
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public rotateSelectedStrokes(angleDeltaRad: number, center?: { x: number; y: number }): void {
    if (this.selectedStrokeIds.size === 0 || angleDeltaRad === 0) return;

    let cx = 0;
    let cy = 0;
    if (center) {
      cx = center.x;
      cy = center.y;
    } else {
      const bbox = this.getBoundingBox();
      if (!bbox) return;
      cx = bbox.x + bbox.width / 2;
      cy = bbox.y + bbox.height / 2;
    }

    const cos = Math.cos(angleDeltaRad);
    const sin = Math.sin(angleDeltaRad);

    for (const stroke of this.strokes) {
      if (this.selectedStrokeIds.has(stroke.id)) {
        for (const p of stroke.points) {
          const dx = p.x - cx;
          const dy = p.y - cy;
          p.x = cx + dx * cos - dy * sin;
          p.y = cy + dx * sin + dy * cos;
        }
      }
    }

    this.pathCache = new WeakMap();
    this.isCacheDirty = true;
    this.redrawAll();
  }

  public transformSelectedStrokes(
    snapshot: StrokeElement[],
    initBbox: { x: number; y: number; width: number; height: number },
    target: { x: number; y: number; width: number; height: number; rotation: number },
    handle?: string | null,
    rotCenter?: { x: number; y: number }
  ): void {
    if (snapshot.length === 0 || !initBbox) return;

    const isRotate = handle === 'rotate' || (handle === undefined && target.rotation !== 0);

    const strokeMap = new Map<string, StrokeElement>();
    for (const s of this.strokes) {
      if (this.selectedStrokeIds.has(s.id)) {
        strokeMap.set(s.id, s);
      }
    }

    if (isRotate) {
      const cx = rotCenter ? rotCenter.x : initBbox.x + initBbox.width / 2;
      const cy = rotCenter ? rotCenter.y : initBbox.y + initBbox.height / 2;
      const rad = (target.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      for (const orig of snapshot) {
        const cur = strokeMap.get(orig.id);
        if (!cur) continue;
        cur.width = orig.width;
        if (cur.points.length !== orig.points.length) {
          cur.points = orig.points.map((p) => ({ ...p }));
        }
        for (let i = 0; i < orig.points.length; i++) {
          const op = orig.points[i];
          const dx = op.x - cx;
          const dy = op.y - cy;
          cur.points[i].x = cx + dx * cos - dy * sin;
          cur.points[i].y = cy + dx * sin + dy * cos;
        }
      }
    } else {
      const scaleX = initBbox.width > 0 ? target.width / initBbox.width : 1;
      const scaleY = initBbox.height > 0 ? target.height / initBbox.height : 1;
      const avgScale = Math.sqrt(Math.abs(scaleX * scaleY));

      for (const orig of snapshot) {
        const cur = strokeMap.get(orig.id);
        if (!cur) continue;
        cur.width = Math.max(1, Math.min(64, Math.round(orig.width * avgScale * 10) / 10));
        if (cur.points.length !== orig.points.length) {
          cur.points = orig.points.map((p) => ({ ...p }));
        }
        for (let i = 0; i < orig.points.length; i++) {
          const op = orig.points[i];
          const u = initBbox.width > 0 ? (op.x - initBbox.x) / initBbox.width : 0;
          const v = initBbox.height > 0 ? (op.y - initBbox.y) / initBbox.height : 0;
          cur.points[i].x = target.x + u * target.width;
          cur.points[i].y = target.y + v * target.height;
        }
      }
    }

    this.pathCache = new WeakMap();
    this.isCacheDirty = true;
    this.redrawAll();
  }

  public cloneSelectedStrokes(): StrokeElement[] {
    const selected = this.getSelectedStrokes();
    return JSON.parse(JSON.stringify(selected));
  }

  public pasteStrokes(strokesToPaste: StrokeElement[], offset: { x: number; y: number } = { x: 24, y: 24 }): StrokeElement[] {
    if (strokesToPaste.length === 0) return [];
    this.saveUndoState();

    const newStrokes: StrokeElement[] = strokesToPaste.map((orig, idx) => {
      const copy: StrokeElement = JSON.parse(JSON.stringify(orig));
      copy.id = generateUUID();
      copy.zIndex = this.strokes.length + idx + 1;
      for (const p of copy.points) {
        p.x += offset.x;
        p.y += offset.y;
      }
      return copy;
    });

    this.strokes.push(...newStrokes);
    this.selectedStrokeIds = new Set(newStrokes.map((s) => s.id));
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
    return newStrokes;
  }

  public deleteSelectedStrokes(): void {
    if (this.selectedStrokeIds.size === 0) return;
    this.saveUndoState();
    this.strokes = this.strokes.filter((s) => !this.selectedStrokeIds.has(s.id));
    this.selectedStrokeIds.clear();
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  public saveUndoState(): void {
    if (this.onSaveUndo) {
      this.onSaveUndo();
      return;
    }
    this.undoStack.push(JSON.parse(JSON.stringify(this.strokes)));
    if (this.undoStack.length > 50) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  public isStylusEraser(e: PointerEvent): boolean {
    return (
      e.pointerType === 'eraser' ||
      (e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0))
    );
  }

  public isStylusSelect(e: PointerEvent): boolean {
    return e.button === 2 || (e.pointerType === 'pen' && (e.buttons & 2) !== 0);
  }

  public selectAllStrokes(): string[] {
    const ids = this.strokes.map((s) => s.id);
    this.selectStrokes(ids);
    return ids;
  }

  public removeRecentTapStrokesNear(x: number, y: number, maxRadius: number = 10, maxCount: number = 3): boolean {
    let removed = false;
    let count = 0;
    while (count < maxCount && this.strokes.length > 0) {
      const last = this.strokes[this.strokes.length - 1];
      const isTinyTap =
        last.tool !== 'shape' &&
        last.points.length <= 3 &&
        last.points.every((p) => Math.hypot(p.x - x, p.y - y) <= maxRadius);
      if (!isTinyTap) break;
      this.strokes.pop();
      count++;
      removed = true;
    }
    if (removed) {
      this.isCacheDirty = true;
      this.redrawAll();
    }
    return removed;
  }

  public commitCurrentStroke(): void {
    if (!this.currentStroke || this.currentStroke.length === 0) return;

    const meta = this.activeStrokeMeta ?? {
      tool: this.brushSettings.tool === 'highlighter' ? 'highlighter' : 'pen',
      color:
        this.brushSettings.tool === 'highlighter'
          ? this.highlighterSettings.color
          : this.penSettings.color,
      width:
        this.brushSettings.tool === 'highlighter'
          ? this.highlighterSettings.width
          : this.penSettings.width,
      opacity:
        this.brushSettings.tool === 'highlighter'
          ? this.highlighterSettings.opacity
          : this.penSettings.opacity,
      blendMode: this.brushSettings.tool === 'highlighter' ? 'multiply' : 'normal',
    };

    if (meta.tool === 'shape') {
      const pts = this.currentStroke;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      if (Math.hypot(maxX - minX, maxY - minY) < 4) {
        this.currentStroke = null;
        this.shapeOrigin = null;
        this.activeStrokeMeta = null;
        this.redrawAll();
        return;
      }
    }

    this.saveUndoState();

    const newElement: StrokeElement = {
      id: generateUUID(),
      type: 'stroke',
      tool: meta.tool,
      ...(meta.shape ? { shape: meta.shape } : {}),
      points: [...this.currentStroke],
      color: meta.color,
      width: meta.width,
      opacity: meta.opacity,
      blendMode: meta.blendMode,
      zIndex: this.strokes.length + 1,
    };

    this.strokes.push(newElement);
    this.currentStroke = null;
    this.shapeOrigin = null;
    this.activeStrokeMeta = null;
    this.isCacheDirty = true;
    this.redrawAll();
    this.notifyChange();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.handlePointerDown.bind(this));
    this.canvas.addEventListener('pointermove', this.handlePointerMove.bind(this));
    this.canvas.addEventListener('pointerup', this.handlePointerUp.bind(this));
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel.bind(this));
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isDrawing) {
        this.lastCursorPos = null;
        this.hidePrecisionCursor();
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        this.lastPenActiveTime = performance.now();
      }
      if (!this.enabled || this.brushSettings.tool === 'select') {
        this.hidePrecisionCursor();
        return;
      }
      if (e.pointerType === 'touch' && !this.isDrawing) {
        this.hidePrecisionCursor();
        return;
      }
      this.positionPrecisionCursor(e.clientX, e.clientY);
    });

    window.addEventListener('blur', () => {
      this.hidePrecisionCursor();
    });
  }

  private shouldRejectTouch(e: PointerEvent): boolean {
    if (e.pointerType === 'pen') {
      this.lastPenActiveTime = performance.now();
      return false;
    }
    if (e.pointerType !== 'touch') return false;
    if (this.palmRejection) return true;
    return performance.now() - this.lastPenActiveTime < 1000;
  }

  private getPointPressure(pressure: number, pointerType: string): number {
    if (pointerType === 'pen') {
      return pressure > 0 ? Math.max(0.05, Math.min(1.0, pressure)) : 0.2;
    }
    return 0.5;
  }

  private getEraserRadius(): number {
    return Math.max(6, this.eraserSettings.width / 2);
  }

  private snapValue(val: number, grid: number): number {
    return grid > 0 ? Math.round(val / grid) * grid : val;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.enabled || this.brushSettings.tool === 'select') return;
    if (this.shouldRejectTouch(e)) return;
    if (this.isDrawing && this.activePointerId !== null && this.activePointerId !== e.pointerId) return;

    if (!this.isStylusEraser(e) && this.isStylusSelect(e)) return;

    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    this.positionPrecisionCursor(e.clientX, e.clientY);

    if (this.isStylusEraser(e)) {
      this.activePointerId = e.pointerId;
      this.isStylusErasing = true;
      this.isDrawing = true;
      this.hasErasedInDrag = false;
      this.lastEraserPoint = { x, y };
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {}
      this.eraseSegment(x, y, x, y, this.getEraserRadius());
      return;
    }

    if (e.button !== 0) return;

    this.activePointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {}

    this.isDrawing = true;
    this.isStylusErasing = false;

    if (this.brushSettings.tool === 'eraser') {
      this.hasErasedInDrag = false;
      this.lastEraserPoint = { x, y };
      this.eraseSegment(x, y, x, y, this.getEraserRadius());
      return;
    }

    if (this.brushSettings.tool === 'shape') {
      const grid = this.getSnapSpacing ? this.getSnapSpacing() : 0;
      const sx = this.snapValue(x, grid);
      const sy = this.snapValue(y, grid);
      this.shapeOrigin = { x: sx, y: sy };
      this.activeStrokeMeta = {
        tool: 'shape',
        shape: this.shapeKind,
        color: this.penSettings.color,
        width: this.penSettings.width,
        opacity: this.penSettings.opacity,
        blendMode: 'normal',
      };
      this.currentStroke = [{ x: sx, y: sy, pressure: 0.5 }, { x: sx, y: sy, pressure: 0.5 }];
      this.renderActiveFrame();
      return;
    }

    const isHighlighter = this.brushSettings.tool === 'highlighter';
    this.activeStrokeMeta = {
      tool: isHighlighter ? 'highlighter' : 'pen',
      color: isHighlighter ? this.highlighterSettings.color : this.penSettings.color,
      width: isHighlighter ? this.highlighterSettings.width : this.penSettings.width,
      opacity: isHighlighter ? this.highlighterSettings.opacity : this.penSettings.opacity,
      blendMode: isHighlighter ? 'multiply' : 'normal',
    };

    const pressure = this.getPointPressure(e.pressure, e.pointerType);
    this.currentStroke = [{ x, y, pressure }];
    this.renderActiveFrame();
  }

  private computeShapePoints(
    origin: { x: number; y: number },
    curX: number,
    curY: number,
    shape: ShapeKind,
    constrain: boolean,
    fromCenter: boolean
  ): StrokePoint[] {
    let x1 = curX;
    let y1 = curY;

    if (shape === 'line' || shape === 'arrow') {
      if (constrain) {
        const dx = x1 - origin.x;
        const dy = y1 - origin.y;
        const len = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);
        const snappedAngle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12);
        x1 = origin.x + len * Math.cos(snappedAngle);
        y1 = origin.y + len * Math.sin(snappedAngle);
      }
      if (fromCenter) {
        const dx = x1 - origin.x;
        const dy = y1 - origin.y;
        return [
          { x: origin.x - dx, y: origin.y - dy, pressure: 0.5 },
          { x: origin.x + dx, y: origin.y + dy, pressure: 0.5 },
        ];
      }
      return [
        { x: origin.x, y: origin.y, pressure: 0.5 },
        { x: x1, y: y1, pressure: 0.5 },
      ];
    }

    let dx = x1 - origin.x;
    let dy = y1 - origin.y;
    if (constrain) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx >= 0 ? 1 : -1) * side;
      dy = (dy >= 0 ? 1 : -1) * side;
    }

    if (fromCenter) {
      return buildQuadFromBounds(origin.x - dx, origin.y - dy, origin.x + dx, origin.y + dy);
    }
    return buildQuadFromBounds(origin.x, origin.y, origin.x + dx, origin.y + dy);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.shouldRejectTouch(e)) return;
    if (!this.enabled || !this.isDrawing) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;

    const rect = this.canvas.getBoundingClientRect();
    this.positionPrecisionCursor(e.clientX, e.clientY);

    if (this.isStylusErasing || this.isStylusEraser(e)) {
      this.isStylusErasing = true;
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const prev = this.lastEraserPoint ?? { x, y };
      this.eraseSegment(prev.x, prev.y, x, y, this.getEraserRadius());
      this.lastEraserPoint = { x, y };
      return;
    }

    if (this.brushSettings.tool === 'eraser') {
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const prev = this.lastEraserPoint ?? { x, y };
      this.eraseSegment(prev.x, prev.y, x, y, this.getEraserRadius());
      this.lastEraserPoint = { x, y };
      return;
    }

    if (!this.currentStroke) return;

    if (this.activeStrokeMeta?.tool === 'shape' && this.shapeOrigin) {
      const grid = this.getSnapSpacing ? this.getSnapSpacing() : 0;
      const rawX = e.clientX - rect.left;
      const rawY = e.clientY - rect.top;
      const sx = this.snapValue(rawX, grid);
      const sy = this.snapValue(rawY, grid);
      this.currentStroke = this.computeShapePoints(
        this.shapeOrigin,
        sx,
        sy,
        this.activeStrokeMeta.shape || this.shapeKind,
        e.shiftKey,
        e.altKey
      );
      this.scheduleActiveRender();
      return;
    }

    // Straight-line ruler when holding Shift with Pen or Highlighter
    if (e.shiftKey && this.currentStroke.length >= 1) {
      const start = this.currentStroke[0];
      let px = e.clientX - rect.left;
      let py = e.clientY - rect.top;
      const dx = px - start.x;
      const dy = py - start.y;
      const angle = Math.atan2(dy, dx);
      // Light magnetic lock to horizontal/vertical within 4 degrees
      const deg = (angle * 180) / Math.PI;
      const mod90 = ((deg % 90) + 90) % 90;
      if (mod90 <= 4 || mod90 >= 86) {
        const snapRad = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
        const len = Math.hypot(dx, dy);
        px = start.x + len * Math.cos(snapRad);
        py = start.y + len * Math.sin(snapRad);
      }
      const press = start.pressure ?? 0.5;
      const steps = Math.max(2, Math.min(24, Math.ceil(Math.hypot(px - start.x, py - start.y) / 16)));
      const linePts: StrokePoint[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        linePts.push({
          x: start.x + (px - start.x) * t,
          y: start.y + (py - start.y) * t,
          pressure: press,
        });
      }
      this.currentStroke = linePts;
      this.scheduleActiveRender();
      return;
    }

    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    const events: (PointerEvent | { clientX: number; clientY: number; pressure: number })[] =
      coalesced && coalesced.length > 0 ? coalesced : [e];

    for (const ev of events) {
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const press = this.getPointPressure(ev.pressure, e.pointerType);

      const last = this.currentStroke[this.currentStroke.length - 1];
      const dist = Math.hypot(px - last.x, py - last.y);
      if (dist >= 0.5) {
        this.currentStroke.push({ x: px, y: py, pressure: press });
      }
    }

    this.scheduleActiveRender();
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.isDrawing) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;

    this.isDrawing = false;
    this.activePointerId = null;
    this.rafPending = false;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {}

    if (this.isStylusErasing) {
      this.isStylusErasing = false;
      this.lastEraserPoint = null;
      if (this.hasErasedInDrag) {
        this.hasErasedInDrag = false;
        this.notifyChange();
      }
      return;
    }

    if (this.brushSettings.tool === 'eraser' || this.brushSettings.tool === 'select') {
      this.lastEraserPoint = null;
      if (this.hasErasedInDrag) {
        this.hasErasedInDrag = false;
        this.notifyChange();
      }
      return;
    }

    if (this.currentStroke && this.currentStroke.length >= 1) {
      this.commitCurrentStroke();
    } else {
      this.currentStroke = null;
      this.shapeOrigin = null;
      this.activeStrokeMeta = null;
      this.redrawAll();
    }
  }

  private handlePointerCancel(e: PointerEvent): void {
    if (!this.isDrawing) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;

    this.isDrawing = false;
    this.activePointerId = null;
    this.rafPending = false;
    this.isStylusErasing = false;
    this.lastEraserPoint = null;
    this.hasErasedInDrag = false;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {}

    if (this.currentStroke && this.currentStroke.length >= 1) {
      this.commitCurrentStroke();
    } else {
      this.currentStroke = null;
      this.shapeOrigin = null;
      this.activeStrokeMeta = null;
      this.redrawAll();
    }
  }

  private distToSegmentSquared(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) {
      const dpx = px - x1;
      const dpy = py - y1;
      return dpx * dpx + dpy * dpy;
    }
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    const dX = px - projX;
    const dY = py - projY;
    return dX * dX + dY * dY;
  }

  private segmentsDistanceSquared(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number
  ): number {
    const cross = (ux: number, uy: number, vx: number, vy: number) => ux * vy - uy * vx;
    const abx = bx - ax;
    const aby = by - ay;
    const cdx = dx - cx;
    const cdy = dy - cy;
    const denom = cross(abx, aby, cdx, cdy);
    if (Math.abs(denom) > 1e-9) {
      const acx = cx - ax;
      const acy = cy - ay;
      const t = cross(acx, acy, cdx, cdy) / denom;
      const u = cross(acx, acy, abx, aby) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
        return 0;
      }
    }
    return Math.min(
      this.distToSegmentSquared(ax, ay, cx, cy, dx, dy),
      this.distToSegmentSquared(bx, by, cx, cy, dx, dy),
      this.distToSegmentSquared(cx, cy, ax, ay, bx, by),
      this.distToSegmentSquared(dx, dy, ax, ay, bx, by)
    );
  }

  private splitFreehandStrokeByEraser(
    stroke: StrokeElement,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number
  ): StrokeElement[] | null {
    const pad = radius + stroke.width * 0.45;
    const padSq = pad * pad;

    let anyHit = false;
    for (let i = 0; i < stroke.points.length - 1; i++) {
      const p1 = stroke.points[i];
      const p2 = stroke.points[i + 1];
      if (this.segmentsDistanceSquared(x1, y1, x2, y2, p1.x, p1.y, p2.x, p2.y) <= padSq) {
        anyHit = true;
        break;
      }
    }
    if (!anyHit) return null;

    // Subdivide segments near the eraser so even sparse fast strokes split smoothly at the boundary
    const densePoints: StrokePoint[] = [stroke.points[0]];
    for (let i = 0; i < stroke.points.length - 1; i++) {
      const p1 = stroke.points[i];
      const p2 = stroke.points[i + 1];
      const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (
        segLen > 5 &&
        this.segmentsDistanceSquared(x1, y1, x2, y2, p1.x, p1.y, p2.x, p2.y) <= padSq * 1.4
      ) {
        const steps = Math.min(40, Math.ceil(segLen / 4));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          densePoints.push({
            x: p1.x + (p2.x - p1.x) * t,
            y: p1.y + (p2.y - p1.y) * t,
            pressure: (p1.pressure ?? 0.5) + ((p2.pressure ?? 0.5) - (p1.pressure ?? 0.5)) * t,
          });
        }
      }
      densePoints.push(p2);
    }

    const runs: StrokePoint[][] = [];
    let currentRun: StrokePoint[] = [];
    for (const pt of densePoints) {
      const erased = this.distToSegmentSquared(pt.x, pt.y, x1, y1, x2, y2) <= padSq;
      if (erased) {
        if (currentRun.length >= 2) {
          runs.push(currentRun);
        }
        currentRun = [];
      } else {
        currentRun.push(pt);
      }
    }
    if (currentRun.length >= 2) {
      runs.push(currentRun);
    }

    return runs.map((pts, idx) => ({
      ...stroke,
      id: idx === 0 ? stroke.id : generateUUID(),
      points: pts,
    }));
  }

  private eraseSegment(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    const r = Math.max(6, radius);

    if (this.eraserSettings.mode === 'partial') {
      let modified = false;
      const nextStrokes: StrokeElement[] = [];

      for (const stroke of this.strokes) {
        if (stroke.points.length === 0) {
          modified = true;
          continue;
        }
        if (stroke.tool === 'shape' || stroke.points.length === 1) {
          const pad = r + stroke.width / 2;
          const padSq = pad * pad;
          let hit = false;
          if (stroke.points.length === 1) {
            const p = stroke.points[0];
            hit = this.distToSegmentSquared(p.x, p.y, x1, y1, x2, y2) <= padSq;
          } else {
            for (const [p1, p2] of getStrokeHitSegments(stroke)) {
              if (this.segmentsDistanceSquared(x1, y1, x2, y2, p1.x, p1.y, p2.x, p2.y) <= padSq) {
                hit = true;
                break;
              }
            }
          }
          if (hit) {
            modified = true;
            this.selectedStrokeIds.delete(stroke.id);
          } else {
            nextStrokes.push(stroke);
          }
          continue;
        }

        const splitResult = this.splitFreehandStrokeByEraser(stroke, x1, y1, x2, y2, r);
        if (splitResult === null) {
          nextStrokes.push(stroke);
        } else {
          modified = true;
          if (splitResult.length === 0) {
            this.selectedStrokeIds.delete(stroke.id);
          } else {
            for (const piece of splitResult) {
              nextStrokes.push(piece);
            }
          }
        }
      }

      if (modified) {
        if (!this.hasErasedInDrag) {
          this.saveUndoState();
          this.hasErasedInDrag = true;
        }
        this.strokes = nextStrokes;
        this.pathCache = new WeakMap();
        this.isCacheDirty = true;
        this.redrawAll();
      }
      return;
    }

    const hits = new Set<string>();
    for (const stroke of this.strokes) {
      const pad = r + stroke.width / 2;
      const padSq = pad * pad;
      if (stroke.points.length === 0) {
        hits.add(stroke.id);
        continue;
      }
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        if (this.distToSegmentSquared(p.x, p.y, x1, y1, x2, y2) <= padSq) {
          hits.add(stroke.id);
        }
        continue;
      }
      for (const [p1, p2] of getStrokeHitSegments(stroke)) {
        if (this.segmentsDistanceSquared(x1, y1, x2, y2, p1.x, p1.y, p2.x, p2.y) <= padSq) {
          hits.add(stroke.id);
          break;
        }
      }
    }

    if (hits.size > 0) {
      if (!this.hasErasedInDrag) {
        this.saveUndoState();
        this.hasErasedInDrag = true;
      }
      this.strokes = this.strokes.filter((s) => !hits.has(s.id));
      for (const id of hits) {
        this.selectedStrokeIds.delete(id);
      }
      this.isCacheDirty = true;
      this.redrawAll();
    }
  }

  public notifyChange(): void {
    if (this.onStrokeChange) {
      this.onStrokeChange(this.getStrokes());
    }
  }

  public getStrokePath(stroke: StrokeElement): Path2D {
    let path = this.pathCache.get(stroke);
    if (!path) {
      path = createStrokePath2D(stroke);
      this.pathCache.set(stroke, path);
    }
    return path;
  }

  private renderActiveStroke(): void {
    if (!this.currentStroke || this.currentStroke.length === 0) return;

    this.ctx.save();
    const meta = this.activeStrokeMeta;
    const isShape = meta?.tool === 'shape';
    const isHighlighter = meta ? meta.tool === 'highlighter' : this.brushSettings.tool === 'highlighter';
    const color = meta ? meta.color : isHighlighter ? this.highlighterSettings.color : this.penSettings.color;
    const width = meta ? meta.width : isHighlighter ? this.highlighterSettings.width : this.penSettings.width;
    const opacity = meta ? meta.opacity : isHighlighter ? this.highlighterSettings.opacity : this.penSettings.opacity;

    if (isShape && meta?.shape) {
      const previewStroke: StrokeElement = {
        id: 'preview',
        type: 'stroke',
        tool: 'shape',
        shape: meta.shape,
        points: this.currentStroke,
        color,
        width,
        opacity,
        blendMode: 'normal',
        zIndex: 9999,
      };
      const path = createShapePath2D(previewStroke);
      renderStrokeOnContext(this.ctx, previewStroke, path);
      this.ctx.restore();
      return;
    }

    this.ctx.globalCompositeOperation = isHighlighter ? 'multiply' : 'source-over';
    this.ctx.globalAlpha = opacity;
    this.ctx.fillStyle = color;

    if (this.currentStroke.length === 1) {
      const p = this.currentStroke[0];
      const r = Math.max(width / 2, 1.5);
      this.ctx.beginPath();
      this.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      this.ctx.fill();
    } else {
      const outline = computeStrokeOutline(
        this.currentStroke,
        width,
        isHighlighter ? 'highlighter' : 'pen',
        true
      );
      renderOutlineOnCanvas(this.ctx, outline);
    }

    this.ctx.restore();
  }

  private updateCache(): void {
    if (!this.isCacheDirty) return;
    const dpr = window.devicePixelRatio || 1;
    const width = this.cacheCanvas.width / dpr;
    const height = this.cacheCanvas.height / dpr;

    this.cacheCtx.clearRect(0, 0, width, height);

    for (const stroke of this.strokes) {
      this.renderStrokeTo(this.cacheCtx, stroke, this.selectedStrokeIds.has(stroke.id));
    }

    this.isCacheDirty = false;
  }

  public redrawAll(): void {
    this.updateCache();
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;

    this.ctx.clearRect(0, 0, width, height);
    this.ctx.save();
    this.ctx.resetTransform();
    this.ctx.drawImage(this.cacheCanvas, 0, 0);
    this.ctx.restore();
  }

  private scheduleActiveRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      if (this.isDrawing) {
        this.renderActiveFrame();
      }
    });
  }

  private renderActiveFrame(): void {
    this.updateCache();
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;

    this.ctx.clearRect(0, 0, width, height);
    this.ctx.save();
    this.ctx.resetTransform();
    this.ctx.drawImage(this.cacheCanvas, 0, 0);
    this.ctx.restore();

    this.renderActiveStroke();
  }

  private renderStrokeTo(ctx: CanvasRenderingContext2D, stroke: StrokeElement, isSelected: boolean): void {
    if (stroke.points.length === 0) return;

    ctx.save();
    if (isSelected) {
      ctx.shadowColor = '#5B8CFF';
      ctx.shadowBlur = 10;
    }

    const path = this.getStrokePath(stroke);
    renderStrokeOnContext(ctx, stroke, path);
    ctx.restore();
  }
}
