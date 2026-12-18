import { importImage, loadAssetImage } from '../ipc-client';
import { ImageElement } from '../types/schema';
import { generateUUID } from './stroke';
import { TransformGizmo } from './transform-gizmo';

export interface MediaManagerOptions {
  container: HTMLElement;
  gizmo: TransformGizmo;
  onChange?: (images: ImageElement[]) => void;
  onBeforeChange?: () => void;
}

export class MediaManager {
  private container: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private canvasAbove: HTMLCanvasElement;
  private ctxAbove: CanvasRenderingContext2D;
  private gizmo: TransformGizmo;
  private images: ImageElement[] = [];
  private bitmaps: Map<string, HTMLImageElement> = new Map();
  private selectedImageId: string | null = null;
  private onChange?: (images: ImageElement[]) => void;
  private onBeforeChange?: () => void;
  private enabled: boolean = false;

  constructor(options: MediaManagerOptions) {
    this.container = options.container;
    this.gizmo = options.gizmo;
    this.onChange = options.onChange;
    this.onBeforeChange = options.onBeforeChange;

    this.canvas = document.createElement('canvas');
    this.canvas.id = 'mediaCanvas';
    this.canvas.className = 'media-canvas';
    const context = this.canvas.getContext('2d', { alpha: true });
    if (!context) {
      throw new Error('Failed to get 2D context for media canvas');
    }
    this.ctx = context;
    this.container.appendChild(this.canvas);

    this.canvasAbove = document.createElement('canvas');
    this.canvasAbove.id = 'mediaCanvasAbove';
    this.canvasAbove.className = 'media-canvas-above';
    const contextAbove = this.canvasAbove.getContext('2d', { alpha: true });
    if (!contextAbove) {
      throw new Error('Failed to get 2D context for mediaCanvasAbove');
    }
    this.ctxAbove = contextAbove;
    this.container.appendChild(this.canvasAbove);

    this.bindEvents();
  }

  public setOnBeforeChange(fn?: () => void): void {
    this.onBeforeChange = fn;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.deselect();
    }
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.canvasAbove.width = Math.floor(width * dpr);
    this.canvasAbove.height = Math.floor(height * dpr);
    this.canvasAbove.style.width = `${width}px`;
    this.canvasAbove.style.height = `${height}px`;
    this.ctxAbove.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.renderAll();
  }

  public getBitmap(id: string): HTMLImageElement | undefined {
    return this.bitmaps.get(id);
  }

  public getImages(): ImageElement[] {
    return this.images.map((img) => ({
      id: img.id,
      type: 'image',
      assetHash: img.assetHash,
      localFilePath: img.localFilePath,
      transform: { ...img.transform },
      zIndex: img.zIndex,
      pinned: img.pinned,
      aboveInk: img.aboveInk,
    }));
  }

  public setImages(images: ImageElement[]): void {
    this.images = images.map((img) => ({
      id: img.id,
      type: 'image',
      assetHash: img.assetHash,
      localFilePath: img.localFilePath,
      transform: { ...img.transform },
      zIndex: img.zIndex,
      pinned: img.pinned,
      aboveInk: img.aboveInk,
    }));
    const validIds = new Set(this.images.map((i) => i.id));
    for (const key of this.bitmaps.keys()) {
      if (!validIds.has(key)) {
        this.bitmaps.delete(key);
      }
    }
    if (this.selectedImageId && !validIds.has(this.selectedImageId)) {
      this.deselect();
    }
    for (const img of this.images) {
      if (!this.bitmaps.has(img.id) && img.assetHash) {
        loadAssetImage(img.assetHash)
          .then((imgEl) => {
            this.bitmaps.set(img.id, imgEl);
            this.renderAll();
          })
          .catch((err) => {
            console.warn(`Failed to load asset image for ${img.id}:`, err);
          });
      }
    }
    this.renderAll();
  }

  public async importImageFile(file: File, x?: number, y?: number): Promise<ImageElement | null> {
    try {
      const base64Data = await this.fileToBase64(file);
      const res = await importImage(base64Data, file.type || 'image/png');

      const imgEl = new Image();
      await new Promise<void>((resolve, reject) => {
        imgEl.onload = () => resolve();
        imgEl.onerror = (err) => reject(err);
        imgEl.src = base64Data;
      });

      const maxDim = 400;
      let w = imgEl.naturalWidth || 300;
      let h = imgEl.naturalHeight || 300;
      if (w > maxDim || h > maxDim) {
        const ratio = Math.min(maxDim / w, maxDim / h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }

      const posX = x !== undefined ? x - w / 2 : window.innerWidth / 2 - w / 2;
      const posY = y !== undefined ? y - h / 2 : window.innerHeight / 2 - h / 2;

      const newId = generateUUID();
      const newImage: ImageElement = {
        id: newId,
        type: 'image',
        assetHash: res.assetHash,
        localFilePath: res.localFilePath,
        transform: {
          x: Math.max(20, Math.round(posX)),
          y: Math.max(20, Math.round(posY)),
          width: w,
          height: h,
          rotation: 0,
        },
        zIndex: this.images.length + 5,
        pinned: false,
      };

      this.onBeforeChange?.();
      this.bitmaps.set(newId, imgEl);
      this.images.push(newImage);
      this.renderAll();
      this.selectImage(newImage.id);
      this.notify();
      return newImage;
    } catch (err) {
      console.error('Failed to import image file:', err);
      return null;
    }
  }

  public selectImage(id: string): void {
    this.selectedImageId = id;
    const img = this.images.find((i) => i.id === id);
    if (img) {
      this.gizmo.attach(
        img.transform,
        {
          onTransformStart: () => {
            this.onBeforeChange?.();
          },
          onTransformChange: (t) => {
            img.transform = { ...t };
            this.renderAll();
          },
          onTransformEnd: () => {
            this.notify();
          },
          onDelete: () => {
            this.deleteSelected();
          },
          onDuplicate: () => {
            this.pasteImage(img, { x: 24, y: 24 });
          },
          onBringForward: () => {
            this.bringForward(id);
          },
          onSendBackward: () => {
            this.sendBackward(id);
          },
        },
        !!img.aboveInk
      );
    }
  }

  private normalizeLayerZIndices(): void {
    let belowIdx = 1;
    let aboveIdx = 1000;
    for (const img of this.images) {
      if (img.aboveInk) {
        img.zIndex = aboveIdx++;
      } else {
        img.zIndex = belowIdx++;
      }
    }
  }

  public bringForward(id?: string): void {
    const targetId = id || this.selectedImageId;
    if (!targetId) return;
    const img = this.images.find((i) => i.id === targetId);
    if (!img) return;
    this.onBeforeChange?.();

    if (!img.aboveInk) {
      const below = this.images.filter((i) => !i.aboveInk);
      const idxInBelow = below.indexOf(img);

      if (idxInBelow < below.length - 1) {
        const nextImg = below[idxInBelow + 1];
        const idxA = this.images.indexOf(img);
        const idxB = this.images.indexOf(nextImg);
        this.images[idxA] = nextImg;
        this.images[idxB] = img;
      } else {
        img.aboveInk = true;
        const above = this.images.filter((i) => i.aboveInk && i !== img);
        this.images = this.images.filter((i) => i !== img);
        if (above.length > 0) {
          const firstAboveIdx = this.images.indexOf(above[0]);
          this.images.splice(firstAboveIdx, 0, img);
        } else {
          this.images.push(img);
        }
      }
    } else {
      const above = this.images.filter((i) => i.aboveInk);
      const idxInAbove = above.indexOf(img);

      if (idxInAbove < above.length - 1) {
        const nextImg = above[idxInAbove + 1];
        const idxA = this.images.indexOf(img);
        const idxB = this.images.indexOf(nextImg);
        this.images[idxA] = nextImg;
        this.images[idxB] = img;
      }
    }

    this.normalizeLayerZIndices();
    this.gizmo.setLayerState(!!img.aboveInk);
    this.renderAll();
    this.notify();
  }

  public sendBackward(id?: string): void {
    const targetId = id || this.selectedImageId;
    if (!targetId) return;
    const img = this.images.find((i) => i.id === targetId);
    if (!img) return;
    this.onBeforeChange?.();

    if (img.aboveInk) {
      const above = this.images.filter((i) => i.aboveInk);
      const idxInAbove = above.indexOf(img);

      if (idxInAbove > 0) {
        const prevImg = above[idxInAbove - 1];
        const idxA = this.images.indexOf(img);
        const idxB = this.images.indexOf(prevImg);
        this.images[idxA] = prevImg;
        this.images[idxB] = img;
      } else {
        img.aboveInk = false;
        const below = this.images.filter((i) => !i.aboveInk && i !== img);
        this.images = this.images.filter((i) => i !== img);
        if (below.length > 0) {
          const lastBelowIdx = this.images.indexOf(below[below.length - 1]);
          this.images.splice(lastBelowIdx + 1, 0, img);
        } else {
          this.images.unshift(img);
        }
      }
    } else {
      const below = this.images.filter((i) => !i.aboveInk);
      const idxInBelow = below.indexOf(img);

      if (idxInBelow > 0) {
        const prevImg = below[idxInBelow - 1];
        const idxA = this.images.indexOf(img);
        const idxB = this.images.indexOf(prevImg);
        this.images[idxA] = prevImg;
        this.images[idxB] = img;
      }
    }

    this.normalizeLayerZIndices();
    this.gizmo.setLayerState(!!img.aboveInk);
    this.renderAll();
    this.notify();
  }

  public cloneSelectedImage(): ImageElement | null {
    if (!this.selectedImageId) return null;
    const img = this.images.find((i) => i.id === this.selectedImageId);
    if (!img) return null;
    return {
      id: img.id,
      type: 'image',
      assetHash: img.assetHash,
      localFilePath: img.localFilePath,
      transform: { ...img.transform },
      zIndex: img.zIndex,
      pinned: img.pinned,
      aboveInk: img.aboveInk,
    };
  }

  public pasteImage(imgToPaste: ImageElement, offset: { x: number; y: number } = { x: 24, y: 24 }): ImageElement {
    this.onBeforeChange?.();
    const copy: ImageElement = {
      id: generateUUID(),
      type: 'image',
      assetHash: imgToPaste.assetHash,
      localFilePath: imgToPaste.localFilePath,
      transform: {
        ...imgToPaste.transform,
        x: Math.round(imgToPaste.transform.x + offset.x),
        y: Math.round(imgToPaste.transform.y + offset.y),
      },
      zIndex: this.images.length + 1,
      pinned: false,
      aboveInk: imgToPaste.aboveInk,
    };

    const existingBitmap = this.bitmaps.get(imgToPaste.id);
    if (existingBitmap) {
      this.bitmaps.set(copy.id, existingBitmap);
    } else if (copy.assetHash) {
      loadAssetImage(copy.assetHash)
        .then((imgEl) => {
          this.bitmaps.set(copy.id, imgEl);
          this.renderAll();
        })
        .catch(() => {});
    }

    this.images.push(copy);
    this.normalizeLayerZIndices();
    this.renderAll();
    this.selectImage(copy.id);
    this.notify();
    return copy;
  }

  public moveSelectedImage(dx: number, dy: number): boolean {
    if (!this.selectedImageId || (dx === 0 && dy === 0)) return false;
    const img = this.images.find((i) => i.id === this.selectedImageId);
    if (!img) return false;
    this.onBeforeChange?.();
    img.transform.x = Math.round(img.transform.x + dx);
    img.transform.y = Math.round(img.transform.y + dy);
    this.gizmo.updateTransform(img.transform);
    this.renderAll();
    this.notify();
    return true;
  }

  public hasSelection(): boolean {
    return this.selectedImageId !== null;
  }

  public deselect(): void {
    this.selectedImageId = null;
    this.gizmo.detach();
  }

  public deleteSelected(): void {
    if (!this.selectedImageId) return;
    this.onBeforeChange?.();
    this.bitmaps.delete(this.selectedImageId);
    this.images = this.images.filter((i) => i.id !== this.selectedImageId);
    this.deselect();
    this.renderAll();
    this.notify();
  }

  private bindEvents(): void {
    window.addEventListener('dragover', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    });

    window.addEventListener('drop', async (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      for (let i = 0; i < files.length; i++) {
        if (files[i].type.startsWith('image/')) {
          await this.importImageFile(files[i], e.clientX, e.clientY);
        }
      }
    });
  }

  public hitTestAboveInk(x: number, y: number): ImageElement | null {
    const aboveImages = this.images.filter((i) => i.aboveInk);
    for (let i = aboveImages.length - 1; i >= 0; i--) {
      const img = aboveImages[i];
      if (this.isPointInImage(x, y, img)) {
        return img;
      }
    }
    return null;
  }

  public hitTestBelowInk(x: number, y: number): ImageElement | null {
    const belowImages = this.images.filter((i) => !i.aboveInk);
    for (let i = belowImages.length - 1; i >= 0; i--) {
      const img = belowImages[i];
      if (this.isPointInImage(x, y, img)) {
        return img;
      }
    }
    return null;
  }

  public hitTest(x: number, y: number): ImageElement | null {
    return this.hitTestAboveInk(x, y) || this.hitTestBelowInk(x, y);
  }

  private isPointInImage(x: number, y: number, img: ImageElement): boolean {
    const { x: ix, y: iy, width, height, rotation } = img.transform;
    const cx = ix + width / 2;
    const cy = iy + height / 2;
    const dx = x - cx;
    const dy = y - cy;
    const rad = (-rotation * Math.PI) / 180;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    return lx >= -width / 2 && lx <= width / 2 && ly >= -height / 2 && ly <= height / 2;
  }

  public hitTestBox(box: { left: number; top: number; right: number; bottom: number }): ImageElement[] {
    const matched: ImageElement[] = [];
    for (const img of this.images) {
      const { x, y, width, height, rotation } = img.transform;
      const cx = x + width / 2;
      const cy = y + height / 2;
      const rad = (rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const hw = width / 2;
      const hh = height / 2;
      const corners = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of corners) {
        const wx = cx + px * cos - py * sin;
        const wy = cy + px * sin + py * cos;
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
      }

      const overlap = !(
        maxX < box.left ||
        minX > box.right ||
        maxY < box.top ||
        minY > box.bottom
      );
      if (overlap) {
        matched.push(img);
      }
    }
    return matched;
  }

  private fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  public renderAll(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;

    this.ctx.clearRect(0, 0, width, height);
    if (this.ctxAbove) {
      this.ctxAbove.clearRect(0, 0, width, height);
    }

    for (const img of this.images) {
      const bitmap = this.bitmaps.get(img.id);
      if (!bitmap || !bitmap.complete) continue;
      const { x, y, width: w, height: h, rotation } = img.transform;

      const targetCtx = img.aboveInk && this.ctxAbove ? this.ctxAbove : this.ctx;

      targetCtx.save();
      const cx = x + w / 2;
      const cy = y + h / 2;

      targetCtx.translate(cx, cy);
      targetCtx.rotate((rotation * Math.PI) / 180);
      targetCtx.drawImage(bitmap, -w / 2, -h / 2, w, h);
      targetCtx.restore();
    }
  }

  private notify(): void {
    if (this.onChange) {
      this.onChange(this.getImages());
    }
  }
}
