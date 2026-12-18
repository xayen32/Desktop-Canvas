export interface GradientStop {
  offset: number;
  color: string;
}

export interface GradientConfig {
  kind: 'linear' | 'radial';
  angleDegrees: number;
  stops: GradientStop[];
}

export interface SolidConfig {
  color: string;
}

export interface ImageBackdropConfig {
  assetHash?: string;
  localFilePath?: string;
  dataUrl?: string;
  fitMode?: 'cover' | 'contain' | 'tile' | 'center';
}

export interface OverlayConfig {
  kind: 'grid' | 'dots' | 'none';
  spacing: number;
  opacity: number;
  snapToGrid?: boolean;
}

export interface BackdropSchema {
  type: 'solid' | 'gradient' | 'image';
  solid?: SolidConfig;
  gradient?: GradientConfig;
  image?: ImageBackdropConfig;
  overlay?: OverlayConfig;
}

export interface OriginalWallpaper {
  path: string;
  style: string;
  tile: string;
}

export interface PenPreferences {
  color: string;
  width: number;
  opacity: number;
}

export interface HighlighterPreferences {
  color: string;
  width: number;
  opacity: number;
}

export interface HudPosition {
  x: number;
  y: number;
}

export type ToolType = 'select' | 'pen' | 'highlighter' | 'shape' | 'eraser';
export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse';
export type EraserMode = 'partial' | 'stroke';

export interface BrushSettings {
  tool: ToolType;
  color: string;
  width: number;
  opacity: number;
}

export interface SettingsSchema {
  schemaVersion: number;
  theme: 'dark' | 'light' | 'auto';
  geometryMode: 'continuous' | 'per-monitor';
  backdrop: BackdropSchema;
  autostart: boolean;
  hotkey: string;
  hotkeySecondary?: string | null;
  firstRunCompleted: boolean;
  originalWallpaper?: OriginalWallpaper | null;
  pen: PenPreferences;
  highlighter: HighlighterPreferences;
  eraserWidth: number;
  eraserMode?: EraserMode;
  lastShape?: ShapeKind;
  palmRejection?: boolean;
  hudPosition?: HudPosition | null;
  lastTool: ToolType;
}

export interface SettingsPatch {
  theme?: 'dark' | 'light' | 'auto';
  geometryMode?: 'continuous' | 'per-monitor';
  backdrop?: BackdropSchema;
  autostart?: boolean;
  hotkey?: string;
  hotkeySecondary?: string | null;
  firstRunCompleted?: boolean;
  originalWallpaper?: OriginalWallpaper | null;
  pen?: PenPreferences;
  highlighter?: HighlighterPreferences;
  eraserWidth?: number;
  eraserMode?: EraserMode;
  lastShape?: ShapeKind;
  palmRejection?: boolean;
  hudPosition?: HudPosition | null;
  lastTool?: ToolType;
}

export interface MonitorInfo {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  dpi: number;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface DisplayTopology {
  virtualX: number;
  virtualY: number;
  virtualWidth: number;
  virtualHeight: number;
  monitors: MonitorInfo[];
}

export interface CanvasTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface StrokePoint {
  x: number;
  y: number;
  pressure?: number;
}

export interface StrokeElement {
  id: string;
  type: 'stroke';
  tool: 'pen' | 'highlighter' | 'eraser' | 'shape';
  shape?: ShapeKind | null;
  points: StrokePoint[];
  color: string;
  width: number;
  opacity: number;
  blendMode: 'normal' | 'multiply';
  zIndex: number;
}

export interface ImageElement {
  id: string;
  type: 'image';
  assetHash: string;
  localFilePath: string;
  src?: string;
  imgElement?: HTMLImageElement;
  transform: CanvasTransform;
  zIndex: number;
  pinned: boolean;
  aboveInk?: boolean;
}

export interface TypographyConfig {
  fontFamily: string;
  fontSize: number;
  color: string;
  fontWeight: 400 | 600 | 700;
}

export interface StickyStyle {
  backgroundColor: string;
  cornerRadius: number;
}

export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface TextNoteElement {
  id: string;
  type: 'textNote';
  title?: string;
  mode?: 'text' | 'checklist';
  content: string;
  checklist?: ChecklistItem[];
  collapsed?: boolean;
  pinned?: boolean;
  typography: TypographyConfig;
  stickyStyle: StickyStyle | null;
  dimensions: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  zIndex: number;
}

export type CanvasElement = StrokeElement | ImageElement | TextNoteElement;

export interface ViewportSchema {
  zoom: number;
  panX: number;
  panY: number;
  virtualBounds: {
    width: number;
    height: number;
  };
}

export interface CanvasStateSchema {
  schemaVersion: number;
  viewport: ViewportSchema;
  backdrop: BackdropSchema;
  elements: CanvasElement[];
}
