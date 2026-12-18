import { ChecklistItem, TextNoteElement } from '../types/schema';
import { Popover } from '../hud/popover';
import { showToast } from '../hud/toast';
import { generateUUID } from './stroke';

export interface StickyPreset {
  name: string;
  bg: string;
  color: string;
  radius: number;
  swatch: string;
}

export const STICKY_PRESETS: StickyPreset[] = [
  { name: 'Transparent', bg: 'transparent', color: '#F3F4F6', radius: 12, swatch: 'transparent' },
  { name: 'Dark Acrylic', bg: '#23252C', color: '#F3F4F6', radius: 12, swatch: '#23252C' },
  { name: 'Midnight Slate', bg: '#1E293B', color: '#F1F5F9', radius: 12, swatch: '#1E293B' },
  { name: 'Warm Amber', bg: '#FEF3C7', color: '#1F2328', radius: 12, swatch: '#FEF3C7' },
  { name: 'Soft Sage', bg: '#DCFCE7', color: '#163020', radius: 12, swatch: '#DCFCE7' },
  { name: 'Soft Sky', bg: '#E0F2FE', color: '#0F2942', radius: 12, swatch: '#E0F2FE' },
  { name: 'Soft Lavender', bg: '#F3E8FF', color: '#2E1A47', radius: 12, swatch: '#F3E8FF' },
  { name: 'Frosted Glass', bg: 'rgba(255, 255, 255, 0.14)', color: '#FFFFFF', radius: 12, swatch: 'rgba(255, 255, 255, 0.25)' },
];

export const NOTE_FONT_OPTIONS: { label: string; family: string }[] = [
  { label: 'Sans', family: 'Segoe UI Variable, Segoe UI, sans-serif' },
  { label: 'Mono', family: 'Cascadia Mono, Consolas, monospace' },
  { label: 'Serif', family: 'Georgia, serif' },
];

const COLLAPSED_HEIGHT = 34;

export function isLightStickyBg(bg: string): boolean {
  const lower = (bg || '').toLowerCase();
  return ['#fef3c7', '#dcfce7', '#e0f2fe', '#f3e8ff', '#ffffff', '#f4f1ea'].includes(lower);
}

export function parseChecklistLines(raw: string): ChecklistItem[] {
  const lines = raw.split(/\r?\n/);
  const items: ChecklistItem[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const checkMatch = trimmed.match(/^(?:[-*•]\s*)?\[(x|X|\s)?\]\s*(.*)$/);
    if (checkMatch) {
      const checked = (checkMatch[1] || '').toLowerCase() === 'x';
      const text = (checkMatch[2] || '').trim();
      if (text) {
        items.push({ id: generateUUID(), text, checked });
      }
      continue;
    }
    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    items.push({
      id: generateUUID(),
      text: bulletMatch ? bulletMatch[1].trim() : trimmed,
      checked: false,
    });
  }
  return items;
}

export function serializeChecklistToText(items: ChecklistItem[]): string {
  return items
    .filter((it) => it.text.trim().length > 0)
    .map((it) => `${it.checked ? '[x]' : '[ ]'} ${it.text.trim()}`)
    .join('\n');
}

export interface TextNotesOptions {
  container: HTMLElement;
  onChange?: (notes: TextNoteElement[]) => void;
  onBeforeChange?: () => void;
  onNoteStateCommit?: (prevNoteState: TextNoteElement) => void;
  onSelectNote?: (noteId: string | null) => void;
  getSnapSpacing?: () => number;
}

export class FloatingTextNotesManager {
  private container: HTMLElement;
  private notes: TextNoteElement[] = [];
  private activeNoteId: string | null = null;
  private onChange?: (notes: TextNoteElement[]) => void;
  private onBeforeChange?: () => void;
  private onNoteStateCommit?: (prevNoteState: TextNoteElement) => void;
  private onSelectNote?: (noteId: string | null) => void;
  private getSnapSpacing?: () => number;
  private enabled: boolean = false;
  private interactive: boolean = false;
  private cascadeIndex: number = 0;
  private activeStylePopover: Popover | null = null;
  private pendingEditBaseline: Map<string, string> = new Map();

  constructor(options: TextNotesOptions) {
    this.container = options.container;
    this.onChange = options.onChange;
    this.onBeforeChange = options.onBeforeChange;
    this.onNoteStateCommit = options.onNoteStateCommit;
    this.onSelectNote = options.onSelectNote;
    this.getSnapSpacing = options.getSnapSpacing;
  }

  public setOnBeforeChange(fn?: () => void): void {
    this.onBeforeChange = fn;
  }

  public setOnNoteStateCommit(fn?: (prevNoteState: TextNoteElement) => void): void {
    this.onNoteStateCommit = fn;
  }

  public setOnSelectNote(fn?: (noteId: string | null) => void): void {
    this.onSelectNote = fn;
  }

  public closeStylePopover(): void {
    if (this.activeStylePopover) {
      this.activeStylePopover.close();
      this.activeStylePopover = null;
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.closeStylePopover();
      this.blurActiveNote();
      this.selectNote(null);
    }
    this.syncPointerEvents();
  }

  /**
   * Controls whether notes accept pointer events (enabled in Select tool,
   * disabled during Pen/Highlighter/Shapes/Eraser so the user can write directly over notes).
   */
  public setInteractive(interactive: boolean): void {
    this.interactive = interactive;
    if (!interactive) {
      this.closeStylePopover();
      this.blurActiveNote();
      this.selectNote(null);
    }
    this.syncPointerEvents();
  }

  private syncPointerEvents(): void {
    const canHit = this.enabled && this.interactive;
    this.container.querySelectorAll('.text-note-container').forEach((el) => {
      (el as HTMLElement).style.pointerEvents = canHit ? 'auto' : 'none';
    });
  }

  public isEditingNote(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return false;
    return !!(
      this.container.contains(active) &&
      (active.closest('.note-content') ||
        active.classList.contains('note-title-input') ||
        active.classList.contains('note-check-text'))
    );
  }

  public blurActiveNote(): void {
    const active = document.activeElement as HTMLElement | null;
    if (active && this.container.contains(active)) {
      active.blur();
    }
  }

  public getActiveNoteId(): string | null {
    return this.activeNoteId;
  }

  public getSelectedNote(): TextNoteElement | null {
    if (!this.activeNoteId) return null;
    return this.notes.find((n) => n.id === this.activeNoteId) || null;
  }

  public selectNote(id: string | null): void {
    this.activeNoteId = id;
    if (!id) {
      this.closeStylePopover();
    }
    this.container.querySelectorAll('.text-note-container').forEach((el) => {
      const noteEl = el as HTMLElement;
      noteEl.classList.toggle('active', id !== null && noteEl.id === `note-${id}`);
    });
    this.onSelectNote?.(id);
  }

  public getNotes(): TextNoteElement[] {
    return this.notes.map((n) => structuredClone(n));
  }

  public isPointInAnyNote(x: number, y: number): TextNoteElement | null {
    const sorted = [...this.notes].sort((a, b) => b.zIndex - a.zIndex);
    for (const note of sorted) {
      const h = note.collapsed ? COLLAPSED_HEIGHT : note.dimensions.height;
      const { x: nx, y: ny, width } = note.dimensions;
      if (x >= nx && x <= nx + width && y >= ny && y <= ny + h) {
        return note;
      }
    }
    return null;
  }

  public setNotes(notes: TextNoteElement[]): void {
    this.closeStylePopover();
    this.notes = notes.map((n) => ({
      ...structuredClone(n),
      mode: n.mode === 'checklist' ? 'checklist' : 'text',
      checklist: Array.isArray(n.checklist) ? n.checklist.map((c) => ({ ...c })) : [],
      collapsed: !!n.collapsed,
      pinned: !!n.pinned,
      stickyStyle: n.stickyStyle
        ? { ...n.stickyStyle }
        : { backgroundColor: '#23252C', cornerRadius: 12 },
    }));
    if (this.activeNoteId && !this.notes.some((n) => n.id === this.activeNoteId)) {
      this.activeNoteId = null;
    }
    this.renderAll();
  }

  public applyExternalNoteUpdates(updatedNotes: TextNoteElement[]): void {
    let changed = false;
    for (const updated of updatedNotes) {
      const existing = this.notes.find((n) => n.id === updated.id);
      if (!existing) continue;
      existing.title = updated.title;
      existing.mode = updated.mode === 'checklist' ? 'checklist' : 'text';
      existing.content = updated.content;
      existing.checklist = Array.isArray(updated.checklist)
        ? updated.checklist.map((c) => ({ ...c }))
        : [];
      existing.collapsed = !!updated.collapsed;
      this.rerenderSingleNote(existing);
      changed = true;
    }
    if (changed) {
      this.syncPointerEvents();
    }
  }

  public createNoteAt(
    x: number,
    y: number,
    options?: {
      textColor?: string;
      backgroundColor?: string;
      mode?: 'text' | 'checklist';
      title?: string;
      content?: string;
      checklist?: ChecklistItem[];
      cascade?: boolean;
    }
  ): TextNoteElement {
    this.onBeforeChange?.();

    let posX = Math.round(x);
    let posY = Math.round(y);
    if (options?.cascade) {
      const step = (this.cascadeIndex % 6) * 24;
      this.cascadeIndex++;
      posX += step;
      posY += step;
    }

    const isChecklist = options?.mode === 'checklist';
    const defaultW = isChecklist ? 268 : 244;
    const defaultH = isChecklist ? 236 : 182;

    posX = Math.max(16, Math.min(Math.max(16, window.innerWidth - defaultW - 16), posX));
    posY = Math.max(16, Math.min(Math.max(16, window.innerHeight - defaultH - 16), posY));

    const defaultBg = options?.backgroundColor ?? '#23252C';
    const isLight = isLightStickyBg(defaultBg);
    const defaultTextColor =
      defaultBg === 'transparent'
        ? options?.textColor || '#F3F4F6'
        : isLight
          ? '#1F2328'
          : '#F3F4F6';

    const items: ChecklistItem[] = isChecklist
      ? options?.checklist && options.checklist.length > 0
        ? options.checklist
        : [{ id: generateUUID(), text: '', checked: false }]
      : [];

    const newNote: TextNoteElement = {
      id: generateUUID(),
      type: 'textNote',
      title: options?.title ?? (isChecklist ? 'Checklist' : ''),
      mode: isChecklist ? 'checklist' : 'text',
      content: options?.content ?? '',
      checklist: items,
      collapsed: false,
      pinned: false,
      typography: {
        fontFamily: 'Segoe UI Variable, Segoe UI, sans-serif',
        fontSize: isChecklist ? 14 : 16,
        color: defaultTextColor,
        fontWeight: 400,
      },
      stickyStyle: {
        backgroundColor: defaultBg,
        cornerRadius: 12,
      },
      dimensions: {
        x: posX,
        y: posY,
        width: defaultW,
        height: defaultH,
      },
      zIndex: this.notes.reduce((max, n) => Math.max(max, n.zIndex), 9) + 1,
    };

    this.notes.push(newNote);
    this.activeNoteId = newNote.id;
    this.renderNoteDom(newNote);
    this.selectNote(newNote.id);
    this.focusNote(newNote.id);
    this.notify();
    return newNote;
  }

  public removeNote(id: string): void {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return;
    if (note.pinned) {
      showToast('Note is pinned — unpin it first to delete', 'info', 2500);
      return;
    }
    this.closeStylePopover();
    this.onBeforeChange?.();
    this.notes = this.notes.filter((n) => n.id !== id);
    if (this.activeNoteId === id) {
      this.activeNoteId = null;
    }
    document.getElementById(`note-${id}`)?.remove();
    this.notify();
  }

  public removeSelectedNote(): boolean {
    if (!this.activeNoteId) return false;
    const before = this.notes.length;
    this.removeNote(this.activeNoteId);
    return this.notes.length < before;
  }

  public cloneSelectedNote(): TextNoteElement | null {
    if (!this.activeNoteId) return null;
    const note = this.notes.find((n) => n.id === this.activeNoteId);
    return note ? structuredClone(note) : null;
  }

  public pasteNote(noteToPaste: TextNoteElement, offset: { x: number; y: number } = { x: 24, y: 24 }): TextNoteElement {
    this.onBeforeChange?.();
    const copy: TextNoteElement = structuredClone(noteToPaste);
    copy.id = generateUUID();
    copy.pinned = false;
    copy.checklist = (copy.checklist || []).map((item) => ({ ...item, id: generateUUID() }));
    copy.zIndex = this.notes.reduce((max, n) => Math.max(max, n.zIndex), 9) + 1;
    copy.dimensions.x = Math.max(
      8,
      Math.min(Math.max(8, window.innerWidth - copy.dimensions.width - 8), Math.round(copy.dimensions.x + offset.x))
    );
    copy.dimensions.y = Math.max(
      8,
      Math.min(Math.max(8, window.innerHeight - copy.dimensions.height - 8), Math.round(copy.dimensions.y + offset.y))
    );
    this.notes.push(copy);
    this.activeNoteId = copy.id;
    this.renderNoteDom(copy);
    this.selectNote(copy.id);
    this.notify();
    return copy;
  }

  public moveSelectedNote(dx: number, dy: number): boolean {
    if (!this.activeNoteId || (dx === 0 && dy === 0)) return false;
    const note = this.notes.find((n) => n.id === this.activeNoteId);
    if (!note || note.pinned) return false;
    this.onBeforeChange?.();
    note.dimensions.x = Math.max(
      8,
      Math.min(Math.max(8, window.innerWidth - note.dimensions.width - 8), Math.round(note.dimensions.x + dx))
    );
    note.dimensions.y = Math.max(
      8,
      Math.min(Math.max(8, window.innerHeight - note.dimensions.height - 8), Math.round(note.dimensions.y + dy))
    );
    const el = document.getElementById(`note-${note.id}`);
    if (el) {
      el.style.left = `${note.dimensions.x}px`;
      el.style.top = `${note.dimensions.y}px`;
    }
    this.notify();
    return true;
  }

  public bringNoteToFront(id?: string): void {
    const targetId = id || this.activeNoteId;
    if (!targetId) return;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) return;
    const maxZ = this.notes.reduce((max, n) => Math.max(max, n.zIndex), 9);
    if (note.zIndex < maxZ) {
      note.zIndex = maxZ + 1;
      const el = document.getElementById(`note-${note.id}`);
      if (el) el.style.zIndex = `${note.zIndex}`;
      this.notify();
    }
  }

  public sendNoteToBack(id?: string): void {
    const targetId = id || this.activeNoteId;
    if (!targetId) return;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) return;
    this.onBeforeChange?.();
    const minZ = this.notes.reduce((min, n) => Math.min(min, n.zIndex), 10);
    note.zIndex = minZ - 1;
    // Normalize back to positive zIndex >= 1
    const sorted = [...this.notes].sort((a, b) => a.zIndex - b.zIndex);
    sorted.forEach((n, idx) => {
      n.zIndex = idx + 1;
      const el = document.getElementById(`note-${n.id}`);
      if (el) el.style.zIndex = `${n.zIndex}`;
    });
    this.notify();
  }

  public toggleNoteMode(id?: string): void {
    const targetId = id || this.activeNoteId;
    if (!targetId) return;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) return;
    this.onBeforeChange?.();

    if (note.mode !== 'checklist') {
      note.mode = 'checklist';
      const parsed = parseChecklistLines(note.content);
      note.checklist = parsed.length > 0 ? parsed : [{ id: generateUUID(), text: '', checked: false }];
      if (note.dimensions.height < 210) {
        note.dimensions.height = 220;
      }
      if ((note.typography.fontSize || 16) === 16) {
        note.typography.fontSize = 14;
      }
    } else {
      note.mode = 'text';
      note.content = serializeChecklistToText(note.checklist || []);
    }
    this.rerenderSingleNote(note);
    this.focusNote(note.id);
    this.notify();
  }

  public toggleNotePin(id?: string): boolean {
    const targetId = id || this.activeNoteId;
    if (!targetId) return false;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) return false;
    this.onBeforeChange?.();
    note.pinned = !note.pinned;
    this.rerenderSingleNote(note);
    this.notify();
    return note.pinned;
  }

  public toggleNoteCollapse(id?: string): boolean {
    const targetId = id || this.activeNoteId;
    if (!targetId) return false;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) return false;
    this.onBeforeChange?.();
    note.collapsed = !note.collapsed;
    this.rerenderSingleNote(note);
    this.notify();
    return note.collapsed;
  }

  public clampAllToViewport(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    for (const note of this.notes) {
      const h = note.collapsed ? COLLAPSED_HEIGHT : note.dimensions.height;
      const clampedX = Math.max(8, Math.min(Math.max(8, width - note.dimensions.width - 8), note.dimensions.x));
      const clampedY = Math.max(8, Math.min(Math.max(8, height - h - 8), note.dimensions.y));
      if (clampedX !== note.dimensions.x || clampedY !== note.dimensions.y) {
        note.dimensions.x = Math.round(clampedX);
        note.dimensions.y = Math.round(clampedY);
        const el = document.getElementById(`note-${note.id}`);
        if (el) {
          el.style.left = `${note.dimensions.x}px`;
          el.style.top = `${note.dimensions.y}px`;
        }
      }
    }
  }

  public renderAll(): void {
    this.container.innerHTML = '';
    const sorted = [...this.notes].sort((a, b) => a.zIndex - b.zIndex);
    for (const note of sorted) {
      this.renderNoteDom(note);
    }
  }

  private rerenderSingleNote(note: TextNoteElement): void {
    const existing = document.getElementById(`note-${note.id}`);
    const nextEl = this.buildNoteElement(note);
    if (existing && existing.parentElement === this.container) {
      this.container.replaceChild(nextEl, existing);
    } else {
      this.container.appendChild(nextEl);
    }
  }

  private readEditableText(contentEl: HTMLElement): string {
    const text = contentEl.innerText.replace(/\r\n/g, '\n');
    if (text === '\n' && (contentEl.textContent || '') === '') {
      return '';
    }
    return text.endsWith('\n') && contentEl.innerHTML === '<br>' ? '' : text;
  }

  private beginFieldEdit(note: TextNoteElement): void {
    if (!this.pendingEditBaseline.has(note.id)) {
      this.pendingEditBaseline.set(note.id, JSON.stringify(note));
    }
  }

  private commitFieldEditIfChanged(note: TextNoteElement): void {
    const raw = this.pendingEditBaseline.get(note.id);
    this.pendingEditBaseline.delete(note.id);
    if (!raw) return;
    if (raw !== JSON.stringify(note)) {
      if (this.onNoteStateCommit) {
        this.onNoteStateCommit(JSON.parse(raw) as TextNoteElement);
      } else {
        this.onBeforeChange?.();
      }
      this.notify();
    }
  }

  private applyNoteStyleToDom(el: HTMLElement, note: TextNoteElement): void {
    const bg = note.stickyStyle ? note.stickyStyle.backgroundColor : 'transparent';
    const isTransparent = !bg || bg === 'transparent';
    const radius = note.stickyStyle ? note.stickyStyle.cornerRadius : 12;
    const textColor = note.typography.color || '#F3F4F6';

    el.classList.toggle('is-transparent', isTransparent);
    el.classList.toggle('is-collapsed', !!note.collapsed);
    el.classList.toggle('is-pinned', !!note.pinned);
    el.classList.toggle('is-checklist', note.mode === 'checklist');

    el.style.backgroundColor = isTransparent ? 'transparent' : bg;
    el.style.borderRadius = `${radius}px`;
    el.style.color = textColor;
    el.style.height = note.collapsed ? `${COLLAPSED_HEIGHT}px` : `${note.dimensions.height}px`;

    const isLightText = !['#1b1b1f', '#1f2328', '#163020', '#0f2942', '#2e1a47', '#000000'].includes(
      textColor.toLowerCase()
    );
    const isLightCard = !isTransparent && isLightStickyBg(bg);
    el.classList.toggle('dark-text-on-transparent', isTransparent && !isLightText);
    el.classList.toggle('light-sticky-card', isLightCard);

    const fontFam = note.typography.fontFamily || 'Segoe UI Variable, Segoe UI, sans-serif';
    const fontSize = note.typography.fontSize || 16;

    const contentEl = el.querySelector('.note-content') as HTMLElement | null;
    if (contentEl) {
      contentEl.style.fontFamily = fontFam;
      contentEl.style.fontSize = `${fontSize}px`;
      contentEl.style.color = textColor;
      contentEl.style.fontWeight = `${note.typography.fontWeight || 400}`;
    }

    const listEl = el.querySelector('.note-checklist-body') as HTMLElement | null;
    if (listEl) {
      listEl.style.fontFamily = fontFam;
      listEl.style.fontSize = `${fontSize}px`;
      listEl.style.color = textColor;
    }

    const swatchDot = el.querySelector('.note-style-swatch') as HTMLElement | null;
    if (swatchDot) {
      swatchDot.style.background = isTransparent
        ? 'linear-gradient(135deg, rgba(255,255,255,0.28) 50%, rgba(0,0,0,0.28) 50%)'
        : bg;
    }
  }

  private renderChecklistContent(
    el: HTMLElement,
    checklistWrap: HTMLElement,
    note: TextNoteElement,
    focusIndex?: number
  ): void {
    const items = note.checklist || [];
    const total = items.length;
    const done = items.filter((i) => i.checked).length;

    const badge = el.querySelector('.note-progress-badge') as HTMLElement | null;
    if (badge) {
      badge.textContent = `${done}/${total}`;
      badge.classList.toggle('all-done', total > 0 && done === total);
      badge.classList.toggle('hidden', total === 0);
    }

    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    checklistWrap.innerHTML = '';

    const progressTrack = document.createElement('div');
    progressTrack.className = 'note-progress-track';
    const progressFill = document.createElement('div');
    progressFill.className = 'note-progress-fill';
    progressFill.style.width = `${pct}%`;
    progressTrack.appendChild(progressFill);
    checklistWrap.appendChild(progressTrack);

    const listEl = document.createElement('div');
    listEl.className = 'note-checklist-items';
    listEl.setAttribute('role', 'list');

    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `note-check-row ${item.checked ? 'checked' : ''}`;
      row.setAttribute('role', 'listitem');

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'note-check-input';
      checkbox.checked = item.checked;
      checkbox.setAttribute('aria-label', item.text ? `Toggle "${item.text}"` : 'Toggle task');

      checkbox.addEventListener('pointerdown', (e) => e.stopPropagation());
      checkbox.addEventListener('change', () => {
        this.onBeforeChange?.();
        item.checked = checkbox.checked;
        row.classList.toggle('checked', item.checked);
        const nowDone = items.filter((i) => i.checked).length;
        const nowPct = items.length > 0 ? Math.round((nowDone / items.length) * 100) : 0;
        progressFill.style.width = `${nowPct}%`;
        if (badge) {
          badge.textContent = `${nowDone}/${items.length}`;
          badge.classList.toggle('all-done', items.length > 0 && nowDone === items.length);
        }
        clearDoneBtn.classList.toggle('hidden', nowDone === 0);
        clearDoneBtn.textContent = `Clear done (${nowDone})`;
        this.notify();
      });

      const textInput = document.createElement('textarea');
      textInput.rows = 1;
      textInput.className = 'note-check-text';
      textInput.value = item.text;
      textInput.placeholder = 'List item...';
      textInput.spellcheck = false;
      textInput.setAttribute('aria-label', 'Checklist item text');

      const syncTextareaHeight = () => {
        textInput.style.height = 'auto';
        textInput.style.height = `${Math.max(20, textInput.scrollHeight)}px`;
      };

      textInput.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.selectNote(note.id);
      });
      textInput.addEventListener('focus', () => {
        this.selectNote(note.id);
        this.beginFieldEdit(note);
        syncTextareaHeight();
      });
      textInput.addEventListener('input', () => {
        if (/[\r\n]/.test(textInput.value)) {
          const sel = textInput.selectionStart ?? textInput.value.length;
          const cleaned = textInput.value.replace(/[\r\n]+/g, '');
          const diff = textInput.value.length - cleaned.length;
          textInput.value = cleaned;
          const pos = Math.max(0, sel - diff);
          try {
            textInput.setSelectionRange(pos, pos);
          } catch {}
        }
        item.text = textInput.value;
        syncTextareaHeight();
        this.notify();
      });
      textInput.addEventListener('blur', () => {
        this.commitFieldEditIfChanged(note);
      });
      textInput.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' && e.ctrlKey) {
          e.preventDefault();
          checkbox.click();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.commitFieldEditIfChanged(note);
          this.onBeforeChange?.();
          const newItem: ChecklistItem = { id: generateUUID(), text: '', checked: false };
          items.splice(idx + 1, 0, newItem);
          note.checklist = items;
          this.renderChecklistContent(el, checklistWrap, note, idx + 1);
          this.notify();
          return;
        }
        if (e.key === 'Backspace' && textInput.value === '' && items.length > 1) {
          e.preventDefault();
          this.pendingEditBaseline.delete(note.id);
          this.onBeforeChange?.();
          items.splice(idx, 1);
          note.checklist = items;
          this.renderChecklistContent(el, checklistWrap, note, Math.max(0, idx - 1));
          this.notify();
          return;
        }
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const swapIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
          if (swapIdx >= 0 && swapIdx < items.length) {
            this.onBeforeChange?.();
            const tmp = items[idx];
            items[idx] = items[swapIdx];
            items[swapIdx] = tmp;
            this.renderChecklistContent(el, checklistWrap, note, swapIdx);
            this.notify();
          }
          return;
        }
        if (e.key === 'ArrowUp' && !e.altKey) {
          if (idx > 0 && textInput.selectionStart === 0) {
            e.preventDefault();
            const inputs = listEl.querySelectorAll<HTMLTextAreaElement>('.note-check-text');
            inputs[idx - 1]?.focus();
          }
        } else if (e.key === 'ArrowDown' && !e.altKey) {
          if (idx < items.length - 1 && textInput.selectionStart === textInput.value.length) {
            e.preventDefault();
            const inputs = listEl.querySelectorAll<HTMLTextAreaElement>('.note-check-text');
            inputs[idx + 1]?.focus();
          }
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'note-check-del';
      delBtn.title = 'Remove item';
      delBtn.setAttribute('aria-label', 'Remove checklist item');
      delBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onBeforeChange?.();
        if (items.length === 1) {
          items[0].text = '';
          items[0].checked = false;
        } else {
          items.splice(idx, 1);
        }
        note.checklist = items;
        this.renderChecklistContent(el, checklistWrap, note, Math.min(idx, items.length - 1));
        this.notify();
      });

      row.appendChild(checkbox);
      row.appendChild(textInput);
      row.appendChild(delBtn);
      listEl.appendChild(row);

      requestAnimationFrame(() => {
        syncTextareaHeight();
      });
    });

    checklistWrap.appendChild(listEl);

    const footer = document.createElement('div');
    footer.className = 'note-checklist-footer';

    const addItemBtn = document.createElement('button');
    addItemBtn.type = 'button';
    addItemBtn.className = 'note-add-item-btn';
    addItemBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add item</span>`;
    addItemBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    addItemBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onBeforeChange?.();
      items.push({ id: generateUUID(), text: '', checked: false });
      note.checklist = items;
      this.renderChecklistContent(el, checklistWrap, note, items.length - 1);
      this.notify();
    });

    const clearDoneBtn = document.createElement('button');
    clearDoneBtn.type = 'button';
    clearDoneBtn.className = `note-clear-done-btn ${done === 0 ? 'hidden' : ''}`;
    clearDoneBtn.textContent = `Clear done (${done})`;
    clearDoneBtn.title = 'Remove all completed items';
    clearDoneBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    clearDoneBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onBeforeChange?.();
      const remaining = items.filter((i) => !i.checked);
      note.checklist = remaining.length > 0 ? remaining : [{ id: generateUUID(), text: '', checked: false }];
      this.renderChecklistContent(el, checklistWrap, note);
      this.notify();
    });

    footer.appendChild(addItemBtn);
    footer.appendChild(clearDoneBtn);
    checklistWrap.appendChild(footer);

    if (focusIndex !== undefined) {
      const inputs = listEl.querySelectorAll<HTMLTextAreaElement>('.note-check-text');
      const target = inputs[focusIndex];
      if (target) {
        target.focus();
        target.setSelectionRange(target.value.length, target.value.length);
      }
    }
  }

  private openNoteStylePopover(anchorEl: HTMLElement, noteEl: HTMLElement, note: TextNoteElement): void {
    this.closeStylePopover();

    const curBg = note.stickyStyle?.backgroundColor || 'transparent';
    const curFont = note.typography.fontFamily || NOTE_FONT_OPTIONS[0].family;
    const curSize = note.typography.fontSize || 16;

    const pop = document.createElement('div');
    pop.className = 'note-style-popover';
    pop.innerHTML = `
      <div class="popover-section">
        <div class="popover-label">Card Style</div>
        <div class="note-swatch-grid">
          ${STICKY_PRESETS.map(
            (p) => `
            <button type="button" class="note-style-dot ${curBg === p.bg ? 'active' : ''}" data-preset="${p.name}" title="${p.name}" aria-label="${p.name}" style="background:${p.swatch};"></button>
          `
          ).join('')}
        </div>
      </div>

      <div class="popover-section">
        <div class="popover-label">Typography</div>
        <div class="note-font-family-row">
          ${NOTE_FONT_OPTIONS.map(
            (f) => `
            <button type="button" class="btn-chip ${curFont.includes(f.family.split(',')[0]) ? 'active' : ''}" data-font="${f.label}">${f.label}</button>
          `
          ).join('')}
        </div>
        <div class="note-type-row">
          <div class="note-size-stepper">
            <button type="button" class="btn-chip" id="notePopFontDown" aria-label="Decrease font size">A−</button>
            <span class="note-size-val" id="notePopSizeVal">${curSize}px</span>
            <button type="button" class="btn-chip" id="notePopFontUp" aria-label="Increase font size">A+</button>
          </div>
          <button type="button" class="btn-chip" id="notePopContrast" title="Toggle light or dark text color">Ink Color</button>
        </div>
      </div>

      <div class="popover-divider"></div>

      <div class="note-pop-actions">
        <button type="button" class="btn-chip" id="notePopTitleBtn">${note.title ? 'Edit Title' : 'Add Title'}</button>
        <button type="button" class="btn-chip ${note.pinned ? 'active' : ''}" id="notePopPinBtn">${note.pinned ? 'Unpin' : 'Pin Lock'}</button>
        <button type="button" class="btn-chip" id="notePopFrontBtn">Front</button>
        <button type="button" class="btn-chip" id="notePopBackBtn">Back</button>
        <button type="button" class="btn-chip" id="notePopDupBtn">Duplicate</button>
      </div>
    `;

    pop.addEventListener('pointerdown', (e) => e.stopPropagation());

    pop.querySelectorAll<HTMLElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = STICKY_PRESETS.find((p) => p.name === btn.dataset.preset);
        if (!preset) return;
        this.onBeforeChange?.();
        note.stickyStyle = { backgroundColor: preset.bg, cornerRadius: preset.radius };
        note.typography.color = preset.color;
        this.applyNoteStyleToDom(noteEl, note);
        pop.querySelectorAll('.note-style-dot').forEach((d) =>
          d.classList.toggle('active', (d as HTMLElement).dataset.preset === preset.name)
        );
        this.notify();
      });
    });

    pop.querySelectorAll<HTMLElement>('[data-font]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const opt = NOTE_FONT_OPTIONS.find((f) => f.label === btn.dataset.font);
        if (!opt) return;
        this.onBeforeChange?.();
        note.typography.fontFamily = opt.family;
        this.applyNoteStyleToDom(noteEl, note);
        pop.querySelectorAll('[data-font]').forEach((b) =>
          b.classList.toggle('active', (b as HTMLElement).dataset.font === opt.label)
        );
        this.notify();
      });
    });

    const sizeVal = pop.querySelector('#notePopSizeVal') as HTMLElement;
    pop.querySelector('#notePopFontDown')?.addEventListener('click', () => {
      this.onBeforeChange?.();
      note.typography.fontSize = Math.max(12, (note.typography.fontSize || 16) - 2);
      if (sizeVal) sizeVal.textContent = `${note.typography.fontSize}px`;
      this.applyNoteStyleToDom(noteEl, note);
      this.notify();
    });

    pop.querySelector('#notePopFontUp')?.addEventListener('click', () => {
      this.onBeforeChange?.();
      note.typography.fontSize = Math.min(34, (note.typography.fontSize || 16) + 2);
      if (sizeVal) sizeVal.textContent = `${note.typography.fontSize}px`;
      this.applyNoteStyleToDom(noteEl, note);
      this.notify();
    });

    pop.querySelector('#notePopContrast')?.addEventListener('click', () => {
      this.onBeforeChange?.();
      const cur = (note.typography.color || '#F3F4F6').toLowerCase();
      note.typography.color = ['#1b1b1f', '#1f2328', '#163020', '#0f2942', '#2e1a47', '#000000'].includes(cur)
        ? '#F3F4F6'
        : '#1F2328';
      this.applyNoteStyleToDom(noteEl, note);
      this.notify();
    });

    pop.querySelector('#notePopTitleBtn')?.addEventListener('click', () => {
      if (note.collapsed) {
        note.collapsed = false;
      }
      if (!note.title) {
        note.title = 'Untitled note';
      }
      this.closeStylePopover();
      this.rerenderSingleNote(note);
      const rendered = document.getElementById(`note-${note.id}`);
      const titleInput = rendered?.querySelector('.note-title-input') as HTMLInputElement | null;
      titleInput?.focus();
      titleInput?.select();
    });

    pop.querySelector('#notePopPinBtn')?.addEventListener('click', () => {
      this.toggleNotePin(note.id);
      this.closeStylePopover();
    });

    pop.querySelector('#notePopFrontBtn')?.addEventListener('click', () => {
      this.bringNoteToFront(note.id);
      this.closeStylePopover();
    });

    pop.querySelector('#notePopBackBtn')?.addEventListener('click', () => {
      this.sendNoteToBack(note.id);
      this.closeStylePopover();
    });

    pop.querySelector('#notePopDupBtn')?.addEventListener('click', () => {
      this.closeStylePopover();
      this.pasteNote(note, { x: 24, y: 24 });
    });

    this.activeStylePopover = new Popover({
      anchorEl,
      content: pop,
      ariaLabel: 'Note Appearance & Actions',
      onClose: () => {
        this.activeStylePopover = null;
      },
    });
  }

  private renderNoteDom(note: TextNoteElement): void {
    const el = this.buildNoteElement(note);
    this.container.appendChild(el);
  }

  private buildNoteElement(note: TextNoteElement): HTMLElement {
    const el = document.createElement('div');
    el.className = `text-note-container ${this.activeNoteId === note.id ? 'active' : ''}`;
    el.id = `note-${note.id}`;

    const { x, y, width, height } = note.dimensions;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.width = `${width}px`;
    el.style.height = note.collapsed ? `${COLLAPSED_HEIGHT}px` : `${height}px`;
    el.style.zIndex = `${note.zIndex}`;
    el.style.pointerEvents = this.enabled && this.interactive ? 'auto' : 'none';

    const items = note.checklist || [];
    const total = items.length;
    const done = items.filter((i) => i.checked).length;
    const isChecklist = note.mode === 'checklist';
    const previewTitle =
      note.title?.trim() ||
      (isChecklist ? items.find((i) => i.text.trim())?.text.trim() || 'Checklist' : note.content.split(/\r?\n/)[0]?.trim() || 'Note');

    el.innerHTML = `
      <div class="note-header">
        <div class="note-header-left">
          <button type="button" class="note-drag-handle" title="${note.pinned ? 'Pinned (drag disabled)' : 'Drag to move'}" aria-label="Drag note handle">
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
              <circle cx="2.5" cy="2.5" r="1.2"/><circle cx="7.5" cy="2.5" r="1.2"/>
              <circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/>
              <circle cx="2.5" cy="11.5" r="1.2"/><circle cx="7.5" cy="11.5" r="1.2"/>
            </svg>
          </button>
          ${
            note.pinned
              ? `<button type="button" class="note-pin-badge" title="Pinned (click to unpin)" aria-label="Unpin note">
                   <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                 </button>`
              : ''
          }
          ${
            note.collapsed
              ? `<span class="note-collapsed-title" title="${previewTitle.replace(/"/g, '&quot;')}">${previewTitle.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>`
              : ''
          }
          <span class="note-progress-badge ${isChecklist && total > 0 ? '' : 'hidden'} ${total > 0 && done === total ? 'all-done' : ''}">${done}/${total}</span>
        </div>
        <div class="note-header-actions">
          <button type="button" class="note-icon-btn note-mode-btn ${isChecklist ? 'is-on' : ''}" title="${isChecklist ? 'Convert to plain note' : 'Convert to checklist'}" aria-label="Toggle checklist mode">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="9 11 12 14 22 4"/>
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
            </svg>
          </button>
          <button type="button" class="note-icon-btn note-style-btn" title="Card color, font & actions" aria-label="Note appearance and actions">
            <span class="note-style-swatch" aria-hidden="true"></span>
            <span>Aa</span>
          </button>
          <button type="button" class="note-icon-btn note-collapse-btn" title="${note.collapsed ? 'Expand note' : 'Collapse note'}" aria-label="${note.collapsed ? 'Expand note' : 'Collapse note'}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              ${note.collapsed ? '<polyline points="6 9 12 15 18 9"/>' : '<polyline points="18 15 12 9 6 15"/>'}
            </svg>
          </button>
          <button type="button" class="note-icon-btn note-close-btn" title="${note.pinned ? 'Unpin note to delete' : 'Delete note'}" aria-label="Delete note">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="note-body ${note.collapsed ? 'hidden' : ''}">
        <input type="text" class="note-title-input ${isChecklist || note.title ? '' : 'hidden'}" placeholder="Title..." spellcheck="false" aria-label="Note title" />
        <div class="note-content ${isChecklist ? 'hidden' : ''}" contenteditable="true" spellcheck="false" data-placeholder="Write a note..." role="textbox" aria-multiline="true" aria-label="Note text"></div>
        <div class="note-checklist-body ${isChecklist ? '' : 'hidden'}"></div>
      </div>
      <div class="note-resize-handle ${note.collapsed || note.pinned ? 'hidden' : ''}" title="Drag to resize" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <line x1="11" y1="4" x2="4" y2="11"/>
          <line x1="11" y1="8.5" x2="8.5" y2="11"/>
        </svg>
      </div>
    `;

    const titleInput = el.querySelector('.note-title-input') as HTMLInputElement;
    titleInput.value = note.title || '';
    const contentEl = el.querySelector('.note-content') as HTMLElement;
    contentEl.textContent = note.content;
    const checklistWrap = el.querySelector('.note-checklist-body') as HTMLElement;

    if (isChecklist) {
      this.renderChecklistContent(el, checklistWrap, note);
    }
    this.applyNoteStyleToDom(el, note);

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.selectNote(note.id);
      this.bringNoteToFront(note.id);
    });
    el.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    titleInput.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.selectNote(note.id);
    });
    titleInput.addEventListener('focus', () => {
      this.selectNote(note.id);
      this.beginFieldEdit(note);
    });
    titleInput.addEventListener('input', () => {
      note.title = titleInput.value;
      this.notify();
    });
    titleInput.addEventListener('blur', () => {
      this.commitFieldEditIfChanged(note);
    });
    titleInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (note.mode === 'checklist') {
          const firstItem = checklistWrap.querySelector<HTMLTextAreaElement>('.note-check-text');
          firstItem?.focus();
        } else {
          contentEl.focus();
        }
      }
    });

    contentEl.addEventListener('focus', () => {
      this.selectNote(note.id);
      this.beginFieldEdit(note);
    });
    contentEl.addEventListener('input', () => {
      note.content = this.readEditableText(contentEl);
      this.notify();
    });
    contentEl.addEventListener('paste', (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData('text/plain') || '';
      document.execCommand('insertText', false, text);
    });
    contentEl.addEventListener('blur', () => {
      note.content = this.readEditableText(contentEl);
      this.commitFieldEditIfChanged(note);
    });

    el.querySelector('.note-pin-badge')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.querySelector('.note-pin-badge')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleNotePin(note.id);
    });

    el.querySelector('.note-mode-btn')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.querySelector('.note-mode-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleNoteMode(note.id);
    });

    const styleBtn = el.querySelector('.note-style-btn') as HTMLElement | null;
    if (styleBtn) {
      styleBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      styleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectNote(note.id);
        this.openNoteStylePopover(styleBtn, el, note);
      });
    }

    el.querySelector('.note-collapse-btn')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.querySelector('.note-collapse-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleNoteCollapse(note.id);
    });

    el.querySelector('.note-close-btn')?.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.querySelector('.note-close-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.removeNote(note.id);
    });

    const handle = el.querySelector('.note-drag-handle') as HTMLElement;
    this.bindNoteDrag(el, handle, note);

    const resizeHandle = el.querySelector('.note-resize-handle') as HTMLElement;
    if (resizeHandle) {
      this.bindNoteResize(el, resizeHandle, note);
    }

    return el;
  }

  private focusNote(id: string): void {
    this.selectNote(id);
    const noteEl = document.getElementById(`note-${id}`);
    const note = this.notes.find((n) => n.id === id);
    if (!noteEl || !note || note.collapsed) return;

    if (note.mode === 'checklist') {
      const checkInput = noteEl.querySelector<HTMLTextAreaElement>('.note-check-text');
      if (checkInput) {
        checkInput.focus();
        checkInput.setSelectionRange(checkInput.value.length, checkInput.value.length);
        return;
      }
    }
    const contentEl = noteEl.querySelector('.note-content') as HTMLElement | null;
    contentEl?.focus();
  }

  private bindNoteDrag(noteEl: HTMLElement, handle: HTMLElement, note: TextNoteElement): void {
    let isDragging = false;
    let hasMoved = false;
    let startClient = { x: 0, y: 0 };
    let startPos = { x: 0, y: 0 };

    handle.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (note.pinned) {
        e.stopPropagation();
        showToast('Note is pinned — unpin in Aa menu to move', 'info', 2000);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      isDragging = true;
      hasMoved = false;
      startClient = { x: e.clientX, y: e.clientY };
      startPos = { x: note.dimensions.x, y: note.dimensions.y };
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {}
      noteEl.classList.add('dragging');
      this.selectNote(note.id);
    });

    handle.addEventListener('pointermove', (e: PointerEvent) => {
      if (!isDragging) return;
      e.stopPropagation();
      const dx = e.clientX - startClient.x;
      const dy = e.clientY - startClient.y;
      if (!hasMoved && Math.hypot(dx, dy) < 2) return;
      if (!hasMoved) {
        this.onBeforeChange?.();
        hasMoved = true;
      }

      let newX = startPos.x + dx;
      let newY = startPos.y + dy;

      const grid = !e.altKey && this.getSnapSpacing ? this.getSnapSpacing() : 0;
      if (grid > 0) {
        newX = Math.round(newX / grid) * grid;
        newY = Math.round(newY / grid) * grid;
      }

      const effH = note.collapsed ? COLLAPSED_HEIGHT : note.dimensions.height;
      newX = Math.max(8, Math.min(Math.max(8, window.innerWidth - note.dimensions.width - 8), newX));
      newY = Math.max(8, Math.min(Math.max(8, window.innerHeight - effH - 8), newY));

      note.dimensions.x = Math.round(newX);
      note.dimensions.y = Math.round(newY);
      noteEl.style.left = `${note.dimensions.x}px`;
      noteEl.style.top = `${note.dimensions.y}px`;
    });

    const endDrag = (e: PointerEvent) => {
      if (!isDragging) return;
      isDragging = false;
      noteEl.classList.remove('dragging');
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {}
      if (hasMoved) {
        this.notify();
      }
      hasMoved = false;
    };

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('lostpointercapture', () => {
      if (!isDragging) return;
      isDragging = false;
      noteEl.classList.remove('dragging');
      if (hasMoved) {
        this.notify();
      }
      hasMoved = false;
    });
  }

  private bindNoteResize(noteEl: HTMLElement, resizeHandle: HTMLElement, note: TextNoteElement): void {
    let isResizing = false;
    let hasResized = false;
    let startX = 0;
    let startY = 0;
    let startW = 0;
    let startH = 0;

    resizeHandle.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 || note.pinned || note.collapsed) return;
      e.preventDefault();
      e.stopPropagation();
      isResizing = true;
      hasResized = false;
      startX = e.clientX;
      startY = e.clientY;
      startW = note.dimensions.width;
      startH = note.dimensions.height;
      try {
        resizeHandle.setPointerCapture(e.pointerId);
      } catch {}
      noteEl.classList.add('resizing');
      this.selectNote(note.id);
    });

    resizeHandle.addEventListener('pointermove', (e: PointerEvent) => {
      if (!isResizing) return;
      e.stopPropagation();
      const deltaX = e.clientX - startX;
      const deltaY = e.clientY - startY;
      if (!hasResized && Math.hypot(deltaX, deltaY) < 2) return;
      if (!hasResized) {
        this.onBeforeChange?.();
        hasResized = true;
      }

      let rawW = startW + deltaX;
      let rawH = startH + deltaY;
      const grid = !e.altKey && this.getSnapSpacing ? this.getSnapSpacing() : 0;
      if (grid > 0) {
        rawW = Math.round(rawW / grid) * grid;
        rawH = Math.round(rawH / grid) * grid;
      }

      const newW = Math.max(180, Math.min(Math.max(180, window.innerWidth - note.dimensions.x - 16), rawW));
      const newH = Math.max(120, Math.min(Math.max(120, window.innerHeight - note.dimensions.y - 16), rawH));

      note.dimensions.width = Math.round(newW);
      note.dimensions.height = Math.round(newH);
      noteEl.style.width = `${note.dimensions.width}px`;
      noteEl.style.height = `${note.dimensions.height}px`;
    });

    const endResize = (e: PointerEvent) => {
      if (!isResizing) return;
      isResizing = false;
      noteEl.classList.remove('resizing');
      try {
        resizeHandle.releasePointerCapture(e.pointerId);
      } catch {}
      if (hasResized) {
        this.notify();
      }
      hasResized = false;
    };

    resizeHandle.addEventListener('pointerup', endResize);
    resizeHandle.addEventListener('pointercancel', endResize);
    resizeHandle.addEventListener('lostpointercapture', () => {
      if (!isResizing) return;
      isResizing = false;
      noteEl.classList.remove('resizing');
      if (hasResized) {
        this.notify();
      }
      hasResized = false;
    });
  }

  private notify(): void {
    if (this.onChange) {
      this.onChange(this.getNotes());
    }
  }
}
