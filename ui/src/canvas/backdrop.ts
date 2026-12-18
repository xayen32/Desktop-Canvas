import { loadAssetImage } from '../ipc-client';
import { BackdropSchema, DisplayTopology } from '../types/schema';

export class BackdropRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private backdrop: BackdropSchema;
  private loadedImage: HTMLImageElement | null = null;
  private cachedImageIsLight: boolean | null = null;
  private loadRequestToken: number = 0;

  constructor(canvas: HTMLCanvasElement, initialBackdrop: BackdropSchema) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) {
      throw new Error('Failed to get 2D context from canvas');
    }
    this.ctx = context;
    this.backdrop = initialBackdrop;

    if (this.backdrop.type === 'image') {
      this.setBackdrop(this.backdrop);
    }
  }

  public getBackdrop(): BackdropSchema {
    return { ...this.backdrop };
  }

  public getLoadedImage(): HTMLImageElement | null {
    return this.loadedImage;
  }

  public setBackdrop(backdrop: BackdropSchema, onLoaded?: () => void): void {
    this.backdrop = backdrop;
    this.cachedImageIsLight = null;
    const token = ++this.loadRequestToken;
    if (this.backdrop.type === 'image' && this.backdrop.image) {
      if (this.backdrop.image.assetHash) {
        loadAssetImage(this.backdrop.image.assetHash)
          .then((img) => {
            if (token !== this.loadRequestToken) return;
            this.loadedImage = img;
            this.cachedImageIsLight = this.sampleImageLuminance(img);
            this.render();
            if (onLoaded) onLoaded();
          })
          .catch((err) => {
            if (token !== this.loadRequestToken) return;
            console.warn('Failed to load canvas backdrop asset image:', err);
            if (onLoaded) onLoaded();
          });
      } else if (this.backdrop.image.dataUrl) {
        this.loadImage(this.backdrop.image.dataUrl, () => {
          if (token === this.loadRequestToken && onLoaded) onLoaded();
        }, token);
      } else {
        this.loadedImage = null;
        this.render();
        if (onLoaded) onLoaded();
      }
    } else {
      this.loadedImage = null;
      this.render();
      if (onLoaded) onLoaded();
    }
  }

  public loadImage(src: string, onLoaded?: () => void, token?: number): void {
    const activeToken = token ?? ++this.loadRequestToken;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (activeToken !== this.loadRequestToken) return;
      this.loadedImage = img;
      this.cachedImageIsLight = this.sampleImageLuminance(img);
      this.render();
      if (onLoaded) onLoaded();
    };
    img.onerror = (err) => {
      if (activeToken !== this.loadRequestToken) return;
      console.warn('Failed to load canvas backdrop image:', err);
      if (onLoaded) onLoaded();
    };
    img.src = src;
  }

  private sampleImageLuminance(img: HTMLImageElement): boolean | null {
    try {
      const sample = document.createElement('canvas');
      sample.width = 16;
      sample.height = 16;
      const sctx = sample.getContext('2d');
      if (!sctx) return null;
      sctx.drawImage(img, 0, 0, 16, 16);
      const data = sctx.getImageData(0, 0, 16, 16).data;
      let total = 0;
      for (let i = 0; i < data.length; i += 4) {
        total += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      }
      return total / (data.length / 4) > 0.56;
    } catch {
      return null;
    }
  }

  private hexLuminance(hex: string): number | null {
    if (!hex || !hex.startsWith('#')) return null;
    const clean = hex.slice(1);
    if (clean.length !== 6 && clean.length !== 3) return null;
    const full =
      clean.length === 3
        ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
        : clean;
    const r = parseInt(full.slice(0, 2), 16) / 255;
    const g = parseInt(full.slice(2, 4), 16) / 255;
    const b = parseInt(full.slice(4, 6), 16) / 255;
    if (isNaN(r) || isNaN(g) || isNaN(b)) return null;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  public isLightBackdrop(): boolean {
    if (this.backdrop.type === 'image') {
      return this.cachedImageIsLight ?? false;
    }
    if (this.backdrop.type === 'solid' && this.backdrop.solid?.color) {
      const lum = this.hexLuminance(this.backdrop.solid.color);
      return lum !== null && lum > 0.55;
    }
    if (this.backdrop.type === 'gradient' && this.backdrop.gradient?.stops?.length) {
      const lums = this.backdrop.gradient.stops
        .map((s) => this.hexLuminance(s.color))
        .filter((v): v is number => v !== null);
      if (lums.length > 0) {
        const avg = lums.reduce((a, b) => a + b, 0) / lums.length;
        return avg > 0.55;
      }
    }
    return false;
  }

  public getSnapSpacing(): number {
    const ov = this.backdrop.overlay;
    if (ov && ov.kind !== 'none' && ov.snapToGrid) {
      return Math.max(8, ov.spacing || 32);
    }
    return 0;
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  public render(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;
    this.renderTo(this.ctx, width, height);
  }

  private renderImageFit(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    img: HTMLImageElement,
    fitMode: string
  ): void {
    if (fitMode === 'cover') {
      const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      const ix = x + (width - w) / 2;
      const iy = y + (height - h) / 2;
      ctx.drawImage(img, ix, iy, w, h);
    } else if (fitMode === 'contain') {
      const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      const ix = x + (width - w) / 2;
      const iy = y + (height - h) / 2;
      ctx.fillStyle = '#000000';
      ctx.fillRect(x, y, width, height);
      ctx.drawImage(img, ix, iy, w, h);
    } else if (fitMode === 'center') {
      const ix = x + (width - img.naturalWidth) / 2;
      const iy = y + (height - img.naturalHeight) / 2;
      ctx.drawImage(img, ix, iy);
    } else if (fitMode === 'tile') {
      ctx.save();
      ctx.translate(x, y);
      const pattern = ctx.createPattern(img, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
      }
      ctx.restore();
    }
  }

  public renderTo(
    targetCtx: CanvasRenderingContext2D,
    width: number,
    height: number,
    topology?: DisplayTopology | null,
    overlayScale: number = 1
  ): void {
    targetCtx.clearRect(0, 0, width, height);

    if (this.backdrop.type === 'solid' && this.backdrop.solid) {
      targetCtx.fillStyle = this.backdrop.solid.color;
      targetCtx.fillRect(0, 0, width, height);
    } else if (this.backdrop.type === 'gradient' && this.backdrop.gradient) {
      const gradConfig = this.backdrop.gradient;
      if (gradConfig.kind === 'radial') {
        const cx = width / 2;
        const cy = height / 2;
        const r = Math.max(width, height) / 2;
        const radial = targetCtx.createRadialGradient(cx, cy, 0, cx, cy, r);
        for (const stop of gradConfig.stops) {
          radial.addColorStop(Math.min(Math.max(stop.offset, 0), 1), stop.color);
        }
        targetCtx.fillStyle = radial;
        targetCtx.fillRect(0, 0, width, height);
      } else {
        const rad = (gradConfig.angleDegrees * Math.PI) / 180;
        const cx = width / 2;
        const cy = height / 2;
        const halfLength = Math.abs(width * Math.cos(rad)) / 2 + Math.abs(height * Math.sin(rad)) / 2;

        const x0 = cx - Math.cos(rad) * halfLength;
        const y0 = cy - Math.sin(rad) * halfLength;
        const x1 = cx + Math.cos(rad) * halfLength;
        const y1 = cy + Math.sin(rad) * halfLength;

        const linear = targetCtx.createLinearGradient(x0, y0, x1, y1);
        for (const stop of gradConfig.stops) {
          linear.addColorStop(Math.min(Math.max(stop.offset, 0), 1), stop.color);
        }
        targetCtx.fillStyle = linear;
        targetCtx.fillRect(0, 0, width, height);
      }
    } else if (this.backdrop.type === 'image' && this.loadedImage) {
      const img = this.loadedImage;
      const fitMode = this.backdrop.image?.fitMode || 'cover';

      if (topology && topology.monitors && topology.monitors.length > 1) {
        targetCtx.fillStyle = '#000000';
        targetCtx.fillRect(0, 0, width, height);
        for (const mon of topology.monitors) {
          const mx = mon.x - topology.virtualX;
          const my = mon.y - topology.virtualY;
          const mw = mon.width;
          const mh = mon.height;
          targetCtx.save();
          targetCtx.beginPath();
          targetCtx.rect(mx, my, mw, mh);
          targetCtx.clip();
          this.renderImageFit(targetCtx, mx, my, mw, mh, img, fitMode);
          targetCtx.restore();
        }
      } else {
        this.renderImageFit(targetCtx, 0, 0, width, height, img, fitMode);
      }
    } else {
      targetCtx.fillStyle = '#1E1F22';
      targetCtx.fillRect(0, 0, width, height);
    }

    if (this.backdrop.overlay && this.backdrop.overlay.kind !== 'none') {
      const { kind, spacing, opacity } = this.backdrop.overlay;
      const scale = Math.max(0.5, overlayScale || 1);
      const step = Math.max(spacing, 8) * scale;
      const isLight = this.isLightBackdrop();
      const overlayColor = isLight ? '#000000' : '#FFFFFF';

      targetCtx.save();
      targetCtx.globalAlpha = Math.min(Math.max(opacity, 0), 1);

      if (kind === 'grid') {
        targetCtx.strokeStyle = overlayColor;
        targetCtx.lineWidth = Math.max(1, scale);
        targetCtx.beginPath();

        for (let x = 0; x <= width; x += step) {
          targetCtx.moveTo(x + 0.5, 0);
          targetCtx.lineTo(x + 0.5, height);
        }
        for (let y = 0; y <= height; y += step) {
          targetCtx.moveTo(0, y + 0.5);
          targetCtx.lineTo(width, y + 0.5);
        }
        targetCtx.stroke();
      } else if (kind === 'dots') {
        targetCtx.fillStyle = overlayColor;
        const dotR = 1.5 * scale;
        for (let x = step / 2; x < width; x += step) {
          for (let y = step / 2; y < height; y += step) {
            targetCtx.beginPath();
            targetCtx.arc(x, y, dotR, 0, Math.PI * 2);
            targetCtx.fill();
          }
        }
      }

      targetCtx.restore();
    }
  }
}
