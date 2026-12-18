import { loadCanvas, saveCanvas } from '../ipc-client';
import {
  BackdropSchema,
  CanvasElement,
  CanvasStateSchema,
  DisplayTopology,
  ImageElement,
  StrokeElement,
  TextNoteElement,
} from '../types/schema';
import { BackdropRenderer } from './backdrop';
import { SceneHistory, SceneSnapshot } from './history';
import { InkingEngine } from './ink-engine';
import { MediaManager } from './media-manager';
import { createStrokePath2D, renderStrokeOnContext } from './stroke';
import { FloatingTextNotesManager, isLightStickyBg } from './text-notes';

export interface RasterPlacement {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export interface SceneGraphOptions {
  backdropRenderer: BackdropRenderer;
  inkEngine: InkingEngine;
  mediaManager: MediaManager;
  textNotesManager: FloatingTextNotesManager;
  defaultBackdrop: BackdropSchema;
}

export class SceneGraphManager {
  private backdropRenderer: BackdropRenderer;
  private inkEngine: InkingEngine;
  private mediaManager: MediaManager;
  private textNotesManager: FloatingTextNotesManager;
  private defaultBackdrop: BackdropSchema;
  private history: SceneHistory = new SceneHistory();
  private saveDebounceTimer: number | null = null;
  private activeSavePromise: Promise<void> | null = null;
  private pendingSave: boolean = false;
  private pendingForceBackup: boolean = false;

  constructor(options: SceneGraphOptions) {
    this.backdropRenderer = options.backdropRenderer;
    this.inkEngine = options.inkEngine;
    this.mediaManager = options.mediaManager;
    this.textNotesManager = options.textNotesManager;
    this.defaultBackdrop = options.defaultBackdrop;

    this.inkEngine.setUndoRedoHandlers({
      onSaveUndo: () => this.recordSnapshot(),
      onUndo: () => { this.undo(); },
      onRedo: () => { this.redo(); },
    });
    this.mediaManager.setOnBeforeChange(() => this.recordSnapshot());
    this.textNotesManager.setOnBeforeChange(() => this.recordSnapshot());
    this.textNotesManager.setOnNoteStateCommit((prevNote) => this.recordSnapshotForNote(prevNote));
  }

  public setDefaultBackdrop(backdrop: BackdropSchema): void {
    this.defaultBackdrop = backdrop;
  }

  public captureSnapshot(): SceneSnapshot {
    return {
      strokes: structuredClone(this.inkEngine.getStrokes()),
      images: this.mediaManager.getImages(),
      notes: structuredClone(this.textNotesManager.getNotes()),
    };
  }

  public recordSnapshot(): void {
    this.history.recordSnapshot(this.captureSnapshot());
  }

  public recordSnapshotForNote(prevNoteState: TextNoteElement): void {
    const snapshot = this.captureSnapshot();
    const idx = snapshot.notes.findIndex((n) => n.id === prevNoteState.id);
    if (idx >= 0) {
      snapshot.notes[idx] = structuredClone(prevNoteState);
    }
    this.history.recordSnapshot(snapshot);
  }

  public canUndo(): boolean {
    return this.history.canUndo();
  }

  public canRedo(): boolean {
    return this.history.canRedo();
  }

  public restoreSnapshot(snapshot: SceneSnapshot): void {
    this.inkEngine.setStrokes(snapshot.strokes);
    this.mediaManager.setImages(snapshot.images);
    this.textNotesManager.setNotes(snapshot.notes);
    this.markDirty();
  }

  public undo(): boolean {
    const current = this.captureSnapshot();
    const prev = this.history.undo(current);
    if (!prev) return false;
    this.restoreSnapshot(prev);
    return true;
  }

  public redo(): boolean {
    const current = this.captureSnapshot();
    const next = this.history.redo(current);
    if (!next) return false;
    this.restoreSnapshot(next);
    return true;
  }

  public clearAll(): void {
    this.recordSnapshot();
    this.inkEngine.setStrokes([]);
    this.mediaManager.setImages([]);
    this.textNotesManager.setNotes([]);
    this.markDirty();
  }

  public serialize(): CanvasStateSchema {
    const strokes = this.inkEngine.getStrokes();
    const images = this.mediaManager.getImages();
    const textNotes = this.textNotesManager.getNotes();

    const elements: CanvasElement[] = [...strokes, ...images, ...textNotes];
    elements.sort((a, b) => a.zIndex - b.zIndex);

    return {
      schemaVersion: 1,
      viewport: {
        zoom: 1.0,
        panX: 0.0,
        panY: 0.0,
        virtualBounds: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
      },
      backdrop: this.backdropRenderer.getBackdrop() || this.defaultBackdrop,
      elements,
    };
  }

  public applyState(state: CanvasStateSchema): void {
    if (!state || !state.elements) return;

    const strokes: StrokeElement[] = [];
    const images: ImageElement[] = [];
    const textNotes: TextNoteElement[] = [];

    for (const el of state.elements) {
      if (el.type === 'stroke') {
        strokes.push(el as StrokeElement);
      } else if (el.type === 'image') {
        images.push(el as ImageElement);
      } else if (el.type === 'textNote') {
        textNotes.push(el as TextNoteElement);
      }
    }

    this.inkEngine.setStrokes(strokes);
    this.mediaManager.setImages(images);
    this.textNotesManager.setNotes(textNotes);
  }

  public markDirty(): void {
    if (this.saveDebounceTimer !== null) {
      window.clearTimeout(this.saveDebounceTimer);
    }
    this.saveDebounceTimer = window.setTimeout(async () => {
      this.saveDebounceTimer = null;
      await this.saveImmediately(false);
    }, 600);
  }

  public async saveImmediately(forceBackup: boolean = false): Promise<void> {
    if (this.saveDebounceTimer !== null) {
      window.clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    this.pendingSave = true;
    if (forceBackup) {
      this.pendingForceBackup = true;
    }

    if (this.activeSavePromise) {
      await this.activeSavePromise;
      return;
    }

    this.activeSavePromise = (async () => {
      while (this.pendingSave) {
        this.pendingSave = false;
        const doBackup = this.pendingForceBackup;
        this.pendingForceBackup = false;
        try {
          const state = this.serialize();
          await saveCanvas(state, doBackup);
          console.log('Canvas state autosaved successfully.');
        } catch (err) {
          console.warn('Canvas save fallback (browser/test mode):', err);
        }
      }
    })();

    try {
      await this.activeSavePromise;
    } finally {
      this.activeSavePromise = null;
    }
  }

  public async loadInitialState(): Promise<void> {
    try {
      const res = await loadCanvas();
      if (res && res.state) {
        this.applyState(res.state);
        this.history.clear();
      }
    } catch (err) {
      console.warn('Canvas load fallback (browser/test mode):', err);
    }
  }

  public renderCompositeToCanvas(
    targetWidth?: number,
    targetHeight?: number,
    placement?: RasterPlacement,
    topology?: DisplayTopology | null,
    options?: { skipChecklists?: boolean }
  ): HTMLCanvasElement | null {
    const width = targetWidth && targetWidth > 0 ? targetWidth : window.innerWidth;
    const height = targetHeight && targetHeight > 0 ? targetHeight : window.innerHeight;
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return null;

    const scale = placement?.scale ?? 1;
    const offsetX = placement?.offsetX ?? 0;
    const offsetY = placement?.offsetY ?? 0;

    this.backdropRenderer.renderTo(ctx, width, height, topology, scale);

    // Ensure any stroke in progress is committed before capturing snapshot
    this.inkEngine.commitCurrentStroke();

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, offsetX, offsetY);

    // 1. Render images below ink
    const imagesBelow = this.mediaManager.getImages().filter((i) => !i.aboveInk);
    for (const imgEl of imagesBelow) {
      const imgSource = this.mediaManager.getBitmap(imgEl.id);
      if (imgSource && imgSource.complete && imgSource.naturalWidth > 0) {
        ctx.save();
        const cx = imgEl.transform.x + imgEl.transform.width / 2;
        const cy = imgEl.transform.y + imgEl.transform.height / 2;
        ctx.translate(cx, cy);
        ctx.rotate((imgEl.transform.rotation * Math.PI) / 180);
        ctx.drawImage(imgSource, -imgEl.transform.width / 2, -imgEl.transform.height / 2, imgEl.transform.width, imgEl.transform.height);
        ctx.restore();
      }
    }

    // 2. Render text notes & checklists below ink (sorted by zIndex, matching live DOM stacking)
    const notes = this.textNotesManager.getNotes().sort((a, b) => a.zIndex - b.zIndex);
    const wrapLines = (text: string, maxWidth: number): string[] => {
      const paragraphs = text.split('\n');
      const lines: string[] = [];
      for (const para of paragraphs) {
        if (para === '') {
          lines.push('');
          continue;
        }
        const words = para.split(' ');
        let curLine = '';
        for (const word of words) {
          const testWithCur = curLine ? `${curLine} ${word}` : word;
          if (ctx.measureText(testWithCur).width <= maxWidth) {
            curLine = testWithCur;
          } else {
            if (curLine) {
              lines.push(curLine);
              curLine = '';
            }
            if (ctx.measureText(word).width <= maxWidth) {
              curLine = word;
            } else {
              for (let i = 0; i < word.length; i++) {
                const char = word[i];
                if (ctx.measureText(curLine + char).width > maxWidth) {
                  if (curLine) lines.push(curLine);
                  curLine = char;
                } else {
                  curLine += char;
                }
              }
            }
          }
        }
        if (curLine) {
          lines.push(curLine);
        }
      }
      return lines;
    };

    for (const note of notes) {
      const isChecklist = note.mode === 'checklist';
      if (options?.skipChecklists && isChecklist) {
        continue;
      }
      const isTransparent = !note.stickyStyle?.backgroundColor || note.stickyStyle.backgroundColor === 'transparent';
      const items = note.checklist || [];
      const hasBody = isChecklist
        ? items.some((i) => i.text.trim() !== '') || (note.title || '').trim() !== ''
        : (note.content || '').trim() !== '' || (note.title || '').trim() !== '';
      if (isTransparent && !hasBody) {
        continue;
      }

      const { x, y, width: nw } = note.dimensions;
      const nh = note.collapsed ? 34 : note.dimensions.height;
      const r = note.stickyStyle?.cornerRadius || 12;
      const isLightCard = !isTransparent && isLightStickyBg(note.stickyStyle?.backgroundColor || '');

      ctx.save();

      if (!isTransparent && note.stickyStyle) {
        ctx.fillStyle = note.stickyStyle.backgroundColor;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 4;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, nw, nh, r);
        } else {
          ctx.rect(x, y, nw, nh);
        }
        ctx.fill();
        ctx.shadowColor = 'transparent';

        ctx.strokeStyle = isLightCard ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.12)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = isLightCard ? 'rgba(0, 0, 0, 0.06)' : 'rgba(0, 0, 0, 0.15)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, nw, 30, note.collapsed ? r : [r, r, 0, 0]);
        } else {
          ctx.rect(x, y, nw, 30);
        }
        ctx.fill();
      } else if (note.collapsed) {
        ctx.fillStyle = 'rgba(20, 22, 26, 0.55)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, nw, nh, r);
        } else {
          ctx.rect(x, y, nw, nh);
        }
        ctx.fill();
      }

      const textColor = note.typography?.color || '#F3F4F6';
      const fontFamily = note.typography?.fontFamily || 'Segoe UI Variable, Segoe UI, sans-serif';
      const fontSize = note.typography?.fontSize || 16;

      if (note.collapsed) {
        const previewText =
          (note.title || '').trim() ||
          (isChecklist
            ? items.find((i) => i.text.trim())?.text.trim() || 'Checklist'
            : note.content.split(/\r?\n/)[0]?.trim() || 'Note');
        ctx.fillStyle = textColor;
        ctx.font = `600 12px ${fontFamily}`;
        ctx.textBaseline = 'middle';
        ctx.beginPath();
        ctx.rect(x + 12, y, Math.max(20, nw - 54), nh);
        ctx.clip();
        ctx.fillText(previewText, x + 14, y + nh / 2);
        if (isChecklist && items.length > 0) {
          const doneCount = items.filter((i) => i.checked).length;
          ctx.restore();
          ctx.save();
          ctx.font = `600 11px ${fontFamily}`;
          ctx.fillStyle = doneCount === items.length ? '#34D399' : '#5B8CFF';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'right';
          ctx.fillText(`${doneCount}/${items.length}`, x + nw - 12, y + nh / 2);
        }
        ctx.restore();
        continue;
      }

      ctx.save();
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, nw, nh, r);
      } else {
        ctx.rect(x, y, nw, nh);
      }
      ctx.clip();

      if (isTransparent) {
        const isDarkText = ['#1b1b1f', '#1f2328', '#163020', '#0f2942', '#2e1a47', '#000000'].includes(
          textColor.toLowerCase()
        );
        ctx.shadowColor = isDarkText ? 'rgba(255, 255, 255, 0.65)' : 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetX = 1;
        ctx.shadowOffsetY = 1;
      }

      const paddingX = 14;
      let cursorY = y + 38;
      const maxWidth = Math.max(24, nw - paddingX * 2);

      // Optional header count badge & title
      if (isChecklist && items.length > 0) {
        const doneCount = items.filter((i) => i.checked).length;
        ctx.save();
        ctx.shadowColor = 'transparent';
        ctx.font = `600 11px ${fontFamily}`;
        ctx.fillStyle = doneCount === items.length ? '#34D399' : '#5B8CFF';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'right';
        ctx.fillText(`${doneCount}/${items.length}`, x + nw - 12, y + 15);
        ctx.restore();
      }

      if (note.title && note.title.trim() !== '') {
        ctx.fillStyle = textColor;
        ctx.font = `600 ${Math.min(20, fontSize + 1)}px ${fontFamily}`;
        ctx.textBaseline = 'top';
        ctx.fillText(note.title.trim(), x + paddingX, cursorY, maxWidth);
        cursorY += Math.min(20, fontSize + 1) * 1.45;
      }

      if (isChecklist) {
        const doneCount = items.filter((i) => i.checked).length;
        const pct = items.length > 0 ? doneCount / items.length : 0;
        ctx.save();
        ctx.shadowColor = 'transparent';
        ctx.fillStyle = isLightCard ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.1)';
        ctx.fillRect(x + paddingX, cursorY, maxWidth, 2);
        if (pct > 0) {
          ctx.fillStyle = doneCount === items.length ? '#34D399' : '#5B8CFF';
          ctx.fillRect(x + paddingX, cursorY, maxWidth * pct, 2);
        }
        ctx.restore();
        cursorY += 10;

        ctx.font = `400 ${fontSize}px ${fontFamily}`;
        ctx.textBaseline = 'top';
        const lineHeight = fontSize * 1.4;
        const boxSize = Math.max(13, Math.round(fontSize * 0.92));
        const textLeft = x + paddingX + boxSize + 8;
        const itemTextMaxW = Math.max(20, nw - paddingX * 2 - boxSize - 8);

        for (const item of items) {
          if (cursorY > y + nh - 12) break;
          if (!item.text.trim()) continue;

          const boxY = cursorY + Math.max(0, (lineHeight - boxSize) / 2 - 1);
          ctx.save();
          ctx.shadowColor = 'transparent';
          if (item.checked) {
            ctx.fillStyle = '#5B8CFF';
            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') {
              ctx.roundRect(x + paddingX, boxY, boxSize, boxSize, 4);
            } else {
              ctx.rect(x + paddingX, boxY, boxSize, boxSize);
            }
            ctx.fill();

            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1.8;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(x + paddingX + boxSize * 0.24, boxY + boxSize * 0.52);
            ctx.lineTo(x + paddingX + boxSize * 0.44, boxY + boxSize * 0.72);
            ctx.lineTo(x + paddingX + boxSize * 0.78, boxY + boxSize * 0.3);
            ctx.stroke();
          } else {
            ctx.strokeStyle = textColor;
            ctx.globalAlpha = 0.55;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') {
              ctx.roundRect(x + paddingX + 0.5, boxY + 0.5, boxSize - 1, boxSize - 1, 4);
            } else {
              ctx.rect(x + paddingX + 0.5, boxY + 0.5, boxSize - 1, boxSize - 1);
            }
            ctx.stroke();
          }
          ctx.restore();

          ctx.save();
          ctx.fillStyle = textColor;
          ctx.globalAlpha = item.checked ? 0.5 : 1.0;
          const wrapped = wrapLines(item.text, itemTextMaxW);
          for (const wLine of wrapped) {
            if (cursorY > y + nh - 4) break;
            ctx.fillText(wLine, textLeft, cursorY);
            if (item.checked && wLine.trim()) {
              const tw = ctx.measureText(wLine).width;
              ctx.strokeStyle = textColor;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(textLeft, cursorY + fontSize * 0.55);
              ctx.lineTo(textLeft + tw, cursorY + fontSize * 0.55);
              ctx.stroke();
            }
            cursorY += lineHeight;
          }
          ctx.restore();
          cursorY += 4;
        }
      } else if (note.content && note.content.trim() !== '') {
        ctx.fillStyle = textColor;
        ctx.font = `${note.typography?.fontWeight || 400} ${fontSize}px ${fontFamily}`;
        ctx.textBaseline = 'top';
        const lines = wrapLines(note.content, maxWidth);
        const lineHeight = fontSize * 1.45;
        for (const line of lines) {
          if (cursorY > y + nh - 4) break;
          ctx.fillText(line, x + paddingX, cursorY);
          cursorY += lineHeight;
        }
      }

      ctx.restore();
      ctx.restore();
    }

    // 3. Render ink strokes & geometric shapes via an offscreen transparent ink layer so highlighter multiply
    // behaves identically to live DOM compositing (never darkening dark backdrops)
    const strokes = this.inkEngine.getStrokes();
    if (strokes.length > 0) {
      const inkLayer = document.createElement('canvas');
      inkLayer.width = width;
      inkLayer.height = height;
      const inkCtx = inkLayer.getContext('2d');
      if (inkCtx) {
        inkCtx.setTransform(scale, 0, 0, scale, offsetX, offsetY);
        for (const stroke of strokes) {
          if (stroke.points.length === 0) continue;
          inkCtx.save();
          const path = createStrokePath2D(stroke);
          renderStrokeOnContext(inkCtx, stroke, path);
          inkCtx.restore();
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(inkLayer, 0, 0);
        ctx.restore();
      }
    }

    // 4. Render images above ink
    const imagesAbove = this.mediaManager.getImages().filter((i) => i.aboveInk);
    for (const imgEl of imagesAbove) {
      const imgSource = this.mediaManager.getBitmap(imgEl.id);
      if (imgSource && imgSource.complete && imgSource.naturalWidth > 0) {
        ctx.save();
        const cx = imgEl.transform.x + imgEl.transform.width / 2;
        const cy = imgEl.transform.y + imgEl.transform.height / 2;
        ctx.translate(cx, cy);
        ctx.rotate((imgEl.transform.rotation * Math.PI) / 180);
        ctx.drawImage(imgSource, -imgEl.transform.width / 2, -imgEl.transform.height / 2, imgEl.transform.width, imgEl.transform.height);
        ctx.restore();
      }
    }

    ctx.restore();
    return offscreen;
  }

  public renderCompositeRaster(
    targetWidth?: number,
    targetHeight?: number,
    placement?: RasterPlacement,
    topology?: DisplayTopology | null
  ): string {
    const offscreen = this.renderCompositeToCanvas(targetWidth, targetHeight, placement, topology);
    return offscreen ? offscreen.toDataURL('image/png') : '';
  }

  public async renderCompositeRasterBytes(
    targetWidth?: number,
    targetHeight?: number,
    placement?: RasterPlacement,
    topology?: DisplayTopology | null,
    options?: { skipChecklists?: boolean }
  ): Promise<Uint8Array | null> {
    const offscreen = this.renderCompositeToCanvas(targetWidth, targetHeight, placement, topology, options);
    if (!offscreen) return null;

    return new Promise<Uint8Array | null>((resolve) => {
      offscreen.toBlob(async (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        const buffer = await blob.arrayBuffer();
        resolve(new Uint8Array(buffer));
      }, 'image/png');
    });
  }
}
