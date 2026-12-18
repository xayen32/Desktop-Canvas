import getStroke from 'perfect-freehand';
import {
  BrushSettings,
  EraserMode,
  ShapeKind,
  StrokeElement,
  StrokePoint,
  ToolType,
} from '../types/schema';

export type { BrushSettings, EraserMode, ShapeKind, StrokeElement, StrokePoint, ToolType };

function hasRealPressureVariation(points: StrokePoint[]): boolean {
  for (const p of points) {
    if (p.pressure !== undefined && Math.abs(p.pressure - 0.5) > 0.02) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a smooth, pressure-responsive outline polygon for a stroke using perfect-freehand.
 */
export function computeStrokeOutline(
  points: StrokePoint[],
  width: number,
  tool: 'pen' | 'highlighter' | 'eraser' | 'shape',
  isComplete: boolean = true
): number[][] {
  if (points.length === 0) return [];

  const isHighlighter = tool === 'highlighter';
  const hasStylusPressure = !isHighlighter && hasRealPressureVariation(points);
  const strokeOptions = {
    size: width,
    thinning: isHighlighter ? 0.0 : hasStylusPressure ? 0.42 : 0.14,
    smoothing: 0.48,
    streamline: isHighlighter ? 0.28 : 0.25,
    simulatePressure: isHighlighter ? false : !hasStylusPressure,
    easing: (t: number) => t,
    last: isComplete,
    start: {
      taper: 0,
      cap: true,
    },
    end: {
      taper: 0,
      cap: true,
    },
  };

  const rawPoints = points.map((p) => [p.x, p.y, p.pressure ?? 0.5]);
  return getStroke(rawPoints, strokeOptions);
}

/**
 * Creates a smooth closed Path2D from an outline polygon using midpoint quadratic curves.
 */
export function createOutlinePath2D(outline: number[][]): Path2D {
  const path = new Path2D();
  const len = outline.length;
  if (len === 0) return path;
  if (len < 3) {
    path.arc(outline[0][0], outline[0][1], 2, 0, Math.PI * 2);
    return path;
  }

  const [firstX, firstY] = outline[0];
  const [lastX, lastY] = outline[len - 1];
  path.moveTo((lastX + firstX) / 2, (lastY + firstY) / 2);

  for (let i = 0; i < len; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % len];
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  path.closePath();
  return path;
}

/**
 * Builds four quad corners [TL, TR, BR, BL] from two corner points for rect/ellipse shapes.
 */
export function buildQuadFromBounds(x0: number, y0: number, x1: number, y1: number): StrokePoint[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  return [
    { x: left, y: top, pressure: 0.5 },
    { x: right, y: top, pressure: 0.5 },
    { x: right, y: bottom, pressure: 0.5 },
    { x: left, y: bottom, pressure: 0.5 },
  ];
}

/**
 * Builds a Path2D for geometric shape strokes (line, arrow, rect, ellipse).
 */
export function createShapePath2D(stroke: StrokeElement): Path2D {
  const path = new Path2D();
  const pts = stroke.points;
  if (pts.length < 2) return path;

  const shape = stroke.shape || 'line';
  if (shape === 'rect') {
    if (pts.length >= 4) {
      path.moveTo(pts[0].x, pts[0].y);
      path.lineTo(pts[1].x, pts[1].y);
      path.lineTo(pts[2].x, pts[2].y);
      path.lineTo(pts[3].x, pts[3].y);
      path.closePath();
    } else {
      const quad = buildQuadFromBounds(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      path.moveTo(quad[0].x, quad[0].y);
      path.lineTo(quad[1].x, quad[1].y);
      path.lineTo(quad[2].x, quad[2].y);
      path.lineTo(quad[3].x, quad[3].y);
      path.closePath();
    }
    return path;
  }

  if (shape === 'ellipse') {
    const q = pts.length >= 4 ? pts : buildQuadFromBounds(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    const ux = (q[1].x - q[0].x) / 2;
    const uy = (q[1].y - q[0].y) / 2;
    const vx = (q[3].x - q[0].x) / 2;
    const vy = (q[3].y - q[0].y) / 2;
    const rx = Math.max(1, Math.hypot(ux, uy));
    const ry = Math.max(1, Math.hypot(vx, vy));
    const rot = Math.atan2(uy, ux);
    path.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
    return path;
  }

  const start = pts[0];
  const end = pts[pts.length - 1];
  path.moveTo(start.x, start.y);
  path.lineTo(end.x, end.y);

  if (shape === 'arrow') {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len > 4) {
      const angle = Math.atan2(dy, dx);
      const headLen = Math.min(len * 0.42, Math.max(12, stroke.width * 3.2));
      const headAngle = Math.PI / 6.5;
      path.moveTo(end.x, end.y);
      path.lineTo(end.x - headLen * Math.cos(angle - headAngle), end.y - headLen * Math.sin(angle - headAngle));
      path.moveTo(end.x, end.y);
      path.lineTo(end.x - headLen * Math.cos(angle + headAngle), end.y - headLen * Math.sin(angle + headAngle));
    }
  }

  return path;
}

/**
 * Returns polyline segments used for hit-testing a StrokeElement (supports shapes & freehand strokes).
 */
export function getStrokeHitSegments(stroke: StrokeElement): [StrokePoint, StrokePoint][] {
  const pts = stroke.points;
  if (pts.length < 2) return [];

  if (stroke.tool === 'shape' && stroke.shape) {
    if (stroke.shape === 'rect') {
      const q = pts.length >= 4 ? pts : buildQuadFromBounds(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      return [
        [q[0], q[1]],
        [q[1], q[2]],
        [q[2], q[3]],
        [q[3], q[0]],
      ];
    }
    if (stroke.shape === 'ellipse') {
      const q = pts.length >= 4 ? pts : buildQuadFromBounds(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
      const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      const ux = (q[1].x - q[0].x) / 2;
      const uy = (q[1].y - q[0].y) / 2;
      const vx = (q[3].x - q[0].x) / 2;
      const vy = (q[3].y - q[0].y) / 2;
      const steps = 28;
      const segs: [StrokePoint, StrokePoint][] = [];
      let prev: StrokePoint | null = null;
      for (let i = 0; i <= steps; i++) {
        const theta = (i / steps) * Math.PI * 2;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        const pt: StrokePoint = {
          x: cx + ux * c + vx * s,
          y: cy + uy * c + vy * s,
        };
        if (prev) segs.push([prev, pt]);
        prev = pt;
      }
      return segs;
    }
    const start = pts[0];
    const end = pts[pts.length - 1];
    return [[start, end]];
  }

  const segs: [StrokePoint, StrokePoint][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    segs.push([pts[i], pts[i + 1]]);
  }
  return segs;
}

/**
 * Creates a cached Path2D for a complete StrokeElement.
 */
export function createStrokePath2D(stroke: StrokeElement): Path2D {
  const path = new Path2D();
  if (stroke.points.length === 0) return path;
  if (stroke.tool === 'shape' && stroke.shape) {
    return createShapePath2D(stroke);
  }
  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    const r = Math.max(stroke.width / 2, 1.5);
    path.arc(p.x, p.y, r, 0, Math.PI * 2);
    return path;
  }
  const outline = computeStrokeOutline(stroke.points, stroke.width, stroke.tool, true);
  return createOutlinePath2D(outline);
}

/**
 * Renders a StrokeElement cleanly onto a 2D context, handling both freehand filled outlines
 * and stroked geometric shapes.
 */
export function renderStrokeOnContext(
  ctx: CanvasRenderingContext2D,
  stroke: StrokeElement,
  path: Path2D
): void {
  ctx.globalCompositeOperation = stroke.blendMode === 'multiply' ? 'multiply' : 'source-over';
  ctx.globalAlpha = stroke.opacity;

  if (stroke.tool === 'shape' && stroke.shape) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  } else {
    ctx.fillStyle = stroke.color;
    ctx.fill(path);
  }
}

/**
 * Renders an outline polygon onto a 2D canvas context with quadratic curve smoothing.
 */
export function renderOutlineOnCanvas(
  ctx: CanvasRenderingContext2D,
  outline: number[][]
): void {
  if (outline.length === 0) return;
  const path = createOutlinePath2D(outline);
  ctx.fill(path);
}

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
