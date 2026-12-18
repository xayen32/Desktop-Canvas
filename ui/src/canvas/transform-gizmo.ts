import { CanvasTransform } from '../types/schema';

export type HandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate' | 'body' | null;

export interface GizmoCallbacks {
  onTransformStart?: (handle?: HandleType) => void;
  onTransformChange: (transform: CanvasTransform, handle?: HandleType) => void;
  onTransformEnd: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onBringForward?: () => void;
  onSendBackward?: () => void;
}

export class TransformGizmo {
  private container: HTMLElement;
  private gizmoEl: HTMLElement;
  private transform: CanvasTransform | null = null;
  private callbacks: GizmoCallbacks | null = null;
  private activeHandle: HandleType = null;
  private hasTransformed: boolean = false;
  private dragStart = { x: 0, y: 0 };
  private initialTransform: CanvasTransform | null = null;
  private visible: boolean = false;
  private getSnapSpacing?: () => number;

  constructor(container: HTMLElement, getSnapSpacing?: () => number) {
    this.container = container;
    this.getSnapSpacing = getSnapSpacing;
    this.gizmoEl = document.createElement('div');
    this.gizmoEl.className = 'transform-gizmo hidden';
    this.createDom();
    this.container.appendChild(this.gizmoEl);
    this.bindEvents();
  }

  private createDom(): void {
    this.gizmoEl.innerHTML = `
      <div class="gizmo-bounds">
        <div class="gizmo-rot-stem"></div>
        <div class="gizmo-handle handle-rot" data-handle="rotate" title="Rotate (Shift to snap 15°)"></div>
        <div class="gizmo-handle handle-nw" data-handle="nw"></div>
        <div class="gizmo-handle handle-n" data-handle="n"></div>
        <div class="gizmo-handle handle-ne" data-handle="ne"></div>
        <div class="gizmo-handle handle-e" data-handle="e"></div>
        <div class="gizmo-handle handle-se" data-handle="se"></div>
        <div class="gizmo-handle handle-s" data-handle="s"></div>
        <div class="gizmo-handle handle-sw" data-handle="sw"></div>
        <div class="gizmo-handle handle-w" data-handle="w"></div>
        <div class="gizmo-body" data-handle="body"></div>
        <div class="gizmo-actions">
          <button type="button" class="gizmo-btn" id="gizmoFrontBtn" title="Bring Forward" aria-label="Bring forward">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
          </button>
          <button type="button" class="gizmo-btn" id="gizmoBackBtn" title="Send Backward" aria-label="Send backward">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          <button type="button" class="gizmo-btn" id="gizmoDupBtn" title="Duplicate (Ctrl+D)" aria-label="Duplicate selection">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
          <button type="button" class="gizmo-btn danger" id="gizmoDelBtn" title="Delete (Del)" aria-label="Delete selection">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
          </button>
        </div>
      </div>
    `;
  }

  public attach(
    transform: CanvasTransform,
    callbacks: GizmoCallbacks,
    isAboveInk: boolean = false,
    showLayerButtons: boolean = true,
    showTransformHandles: boolean = true,
    showRotateOnly: boolean = false
  ): void {
    this.transform = { ...transform };
    this.callbacks = callbacks;
    this.visible = true;
    this.gizmoEl.classList.remove('hidden');
    this.setLayerState(isAboveInk);
    this.showLayerControls(showLayerButtons);
    if (showRotateOnly) {
      this.configureHandles({ showResize: false, showRotate: true });
    } else {
      this.showTransformHandles(showTransformHandles);
    }
    const dupBtn = this.gizmoEl.querySelector('#gizmoDupBtn') as HTMLElement | null;
    if (dupBtn) {
      dupBtn.style.display = callbacks.onDuplicate ? '' : 'none';
    }
    this.updatePosition();
  }

  public configureHandles(options: { showResize?: boolean; showRotate?: boolean }): void {
    const showResize = options.showResize ?? true;
    const showRotate = options.showRotate ?? true;

    const resizeHandles = this.gizmoEl.querySelectorAll('.gizmo-handle:not(.handle-rot)');
    resizeHandles.forEach((el) => {
      (el as HTMLElement).style.display = showResize ? '' : 'none';
    });

    const rotElements = this.gizmoEl.querySelectorAll('.handle-rot, .gizmo-rot-stem');
    rotElements.forEach((el) => {
      (el as HTMLElement).style.display = showRotate ? '' : 'none';
    });
  }

  public showLayerControls(show: boolean): void {
    const frontBtn = this.gizmoEl.querySelector('#gizmoFrontBtn') as HTMLElement;
    const backBtn = this.gizmoEl.querySelector('#gizmoBackBtn') as HTMLElement;
    if (frontBtn) frontBtn.style.display = show ? '' : 'none';
    if (backBtn) backBtn.style.display = show ? '' : 'none';
  }

  public showTransformHandles(show: boolean): void {
    const handles = this.gizmoEl.querySelectorAll('.gizmo-handle, .gizmo-rot-stem');
    handles.forEach((el) => {
      (el as HTMLElement).style.display = show ? '' : 'none';
    });
  }

  public setLayerState(isAboveInk: boolean): void {
    const frontBtn = this.gizmoEl.querySelector('#gizmoFrontBtn') as HTMLElement;
    const backBtn = this.gizmoEl.querySelector('#gizmoBackBtn') as HTMLElement;
    if (frontBtn && backBtn) {
      frontBtn.title = isAboveInk ? 'Bring Forward' : 'Bring Forward (Step up layer / above ink)';
      backBtn.title = isAboveInk ? 'Send Backward (Step down layer / below ink)' : 'Send Backward';
    }
  }

  public detach(): void {
    this.transform = null;
    this.callbacks = null;
    this.visible = false;
    this.gizmoEl.classList.add('hidden');
  }

  public isAttached(): boolean {
    return this.visible && this.transform !== null;
  }

  public updateTransform(transform: CanvasTransform): void {
    if (!this.visible) return;
    this.transform = { ...transform };
    this.updatePosition();
  }

  private updatePosition(): void {
    if (!this.transform) return;
    const { x, y, width, height, rotation } = this.transform;
    this.gizmoEl.style.left = `${x}px`;
    this.gizmoEl.style.top = `${y}px`;
    this.gizmoEl.style.width = `${width}px`;
    this.gizmoEl.style.height = `${height}px`;
    this.gizmoEl.style.transform = `rotate(${rotation}deg)`;
  }

  private bindEvents(): void {
    const onPointerDown = (e: PointerEvent) => {
      if ((e.button !== 0 && e.button !== 2) || !this.transform) return;
      const target = e.target as HTMLElement;
      let handle = target.dataset.handle as HandleType;

      if (!handle) {
        if (target === this.gizmoEl || target.closest('.gizmo-bounds') || target.classList.contains('gizmo-bounds')) {
          if (target.closest('.gizmo-actions')) return;
          handle = 'body';
        }
      }

      if (handle) {
        e.preventDefault();
        e.stopPropagation();
        this.activeHandle = handle;
        this.hasTransformed = false;
        this.dragStart = { x: e.clientX, y: e.clientY };
        this.initialTransform = { ...this.transform };
        try {
          this.gizmoEl.setPointerCapture(e.pointerId);
        } catch {}
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!this.activeHandle || !this.initialTransform || !this.transform) return;
      e.stopPropagation();

      const dx = e.clientX - this.dragStart.x;
      const dy = e.clientY - this.dragStart.y;
      if (!this.hasTransformed && Math.hypot(dx, dy) < 1) return;

      if (!this.hasTransformed) {
        this.hasTransformed = true;
        this.callbacks?.onTransformStart?.(this.activeHandle);
      }

      const init = this.initialTransform;
      const minSize = 24;

      if (this.activeHandle === 'rotate') {
        const cx = init.x + init.width / 2;
        const cy = init.y + init.height / 2;
        const rad = Math.atan2(e.clientY - cy, e.clientX - cx);
        let deg = (rad * 180) / Math.PI + 90;
        if (e.shiftKey) {
          deg = Math.round(deg / 15) * 15;
        }
        this.transform = {
          ...init,
          rotation: Math.round(deg),
        };
      } else if (this.activeHandle === 'body') {
        const grid = !e.altKey && this.getSnapSpacing ? this.getSnapSpacing() : 0;
        const nextX = grid > 0 ? Math.round((init.x + dx) / grid) * grid : Math.round(init.x + dx);
        const nextY = grid > 0 ? Math.round((init.y + dy) / grid) * grid : Math.round(init.y + dy);
        this.transform = {
          ...init,
          x: nextX,
          y: nextY,
        };
      } else {
        // Transform screen-space delta into local rotated axes so resizing rotated elements keeps the opposite edge stationary
        const rad = (init.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const ldx = dx * cos + dy * sin;
        const ldy = -dx * sin + dy * cos;

        const aspect = init.width / Math.max(init.height, 1);
        let newW = init.width;
        let newH = init.height;
        let anchorLocalX = 0; // -1 = left, +1 = right, 0 = center
        let anchorLocalY = 0;

        if (this.activeHandle === 'se') {
          newW = Math.max(minSize, init.width + ldx);
          newH = !e.shiftKey ? Math.max(minSize, newW / aspect) : Math.max(minSize, init.height + ldy);
          if (!e.shiftKey) newW = Math.max(minSize, newH * aspect);
          anchorLocalX = -1;
          anchorLocalY = -1;
        } else if (this.activeHandle === 'sw') {
          newW = Math.max(minSize, init.width - ldx);
          newH = !e.shiftKey ? Math.max(minSize, newW / aspect) : Math.max(minSize, init.height + ldy);
          if (!e.shiftKey) newW = Math.max(minSize, newH * aspect);
          anchorLocalX = 1;
          anchorLocalY = -1;
        } else if (this.activeHandle === 'ne') {
          newW = Math.max(minSize, init.width + ldx);
          newH = !e.shiftKey ? Math.max(minSize, newW / aspect) : Math.max(minSize, init.height - ldy);
          if (!e.shiftKey) newW = Math.max(minSize, newH * aspect);
          anchorLocalX = -1;
          anchorLocalY = 1;
        } else if (this.activeHandle === 'nw') {
          newW = Math.max(minSize, init.width - ldx);
          newH = !e.shiftKey ? Math.max(minSize, newW / aspect) : Math.max(minSize, init.height - ldy);
          if (!e.shiftKey) newW = Math.max(minSize, newH * aspect);
          anchorLocalX = 1;
          anchorLocalY = 1;
        } else if (this.activeHandle === 'e') {
          newW = Math.max(minSize, init.width + ldx);
          anchorLocalX = -1;
        } else if (this.activeHandle === 'w') {
          newW = Math.max(minSize, init.width - ldx);
          anchorLocalX = 1;
        } else if (this.activeHandle === 's') {
          newH = Math.max(minSize, init.height + ldy);
          anchorLocalY = -1;
        } else if (this.activeHandle === 'n') {
          newH = Math.max(minSize, init.height - ldy);
          anchorLocalY = 1;
        }

        const localShiftX = (-anchorLocalX * (newW - init.width)) / 2;
        const localShiftY = (-anchorLocalY * (newH - init.height)) / 2;

        const worldShiftX = localShiftX * cos - localShiftY * sin;
        const worldShiftY = localShiftX * sin + localShiftY * cos;

        const newCx = init.x + init.width / 2 + worldShiftX;
        const newCy = init.y + init.height / 2 + worldShiftY;

        this.transform = {
          x: Math.round(newCx - newW / 2),
          y: Math.round(newCy - newH / 2),
          width: Math.round(newW),
          height: Math.round(newH),
          rotation: init.rotation,
        };
      }

      this.updatePosition();
      if (this.callbacks) {
        this.callbacks.onTransformChange(this.transform, this.activeHandle);
      }
    };

    const finishDrag = (e?: PointerEvent) => {
      if (!this.activeHandle) return;
      const didTransform = this.hasTransformed;
      this.activeHandle = null;
      this.hasTransformed = false;
      if (e) {
        try {
          this.gizmoEl.releasePointerCapture(e.pointerId);
        } catch {}
      }
      if (didTransform && this.callbacks) {
        this.callbacks.onTransformEnd();
      }
    };

    this.gizmoEl.addEventListener('pointerdown', onPointerDown);
    this.gizmoEl.addEventListener('pointermove', onPointerMove);
    this.gizmoEl.addEventListener('pointerup', finishDrag);
    this.gizmoEl.addEventListener('pointercancel', finishDrag);
    this.gizmoEl.addEventListener('lostpointercapture', () => finishDrag());

    const delBtn = this.gizmoEl.querySelector('#gizmoDelBtn');
    if (delBtn) {
      delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.callbacks && this.callbacks.onDelete) {
          this.callbacks.onDelete();
        }
      });
    }

    const dupBtn = this.gizmoEl.querySelector('#gizmoDupBtn');
    if (dupBtn) {
      dupBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      dupBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks?.onDuplicate?.();
      });
    }

    const frontBtn = this.gizmoEl.querySelector('#gizmoFrontBtn');
    if (frontBtn) {
      frontBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      frontBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.callbacks && this.callbacks.onBringForward) {
          this.callbacks.onBringForward();
        }
      });
    }

    const backBtn = this.gizmoEl.querySelector('#gizmoBackBtn');
    if (backBtn) {
      backBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      backBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.callbacks && this.callbacks.onSendBackward) {
          this.callbacks.onSendBackward();
        }
      });
    }
  }
}
