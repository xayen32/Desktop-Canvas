import { ImageElement, StrokeElement, TextNoteElement } from '../types/schema';

export interface SceneSnapshot {
  strokes: StrokeElement[];
  images: ImageElement[];
  notes: TextNoteElement[];
}

export class SceneHistory {
  private undoStack: SceneSnapshot[] = [];
  private redoStack: SceneSnapshot[] = [];
  private readonly maxDepth: number = 50;
  private isApplying: boolean = false;

  public recordSnapshot(snapshot: SceneSnapshot): void {
    if (this.isApplying) return;
    this.undoStack.push(structuredClone(snapshot));
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public undo(currentSnapshot: SceneSnapshot): SceneSnapshot | null {
    if (this.undoStack.length === 0) return null;
    this.isApplying = true;
    try {
      const prev = this.undoStack.pop()!;
      this.redoStack.push(structuredClone(currentSnapshot));
      return structuredClone(prev);
    } finally {
      this.isApplying = false;
    }
  }

  public redo(currentSnapshot: SceneSnapshot): SceneSnapshot | null {
    if (this.redoStack.length === 0) return null;
    this.isApplying = true;
    try {
      const next = this.redoStack.pop()!;
      this.undoStack.push(structuredClone(currentSnapshot));
      return structuredClone(next);
    } finally {
      this.isApplying = false;
    }
  }

  public clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
