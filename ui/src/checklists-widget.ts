import { isLightStickyBg, serializeChecklistToText } from './canvas/text-notes';
import { generateUUID } from './canvas/stroke';
import {
  getSettings,
  loadCanvas,
  onSyncChecklists,
  OverlayCardRegion,
  patchChecklistNotes,
  syncChecklistOverlayRegions,
  toggleMode,
} from './ipc-client';
import { ChecklistItem, TextNoteElement } from './types/schema';

const COLLAPSED_HEIGHT = 34;

const DEMO_PREVIEW_NOTES: TextNoteElement[] = [
  {
    id: 'demo-transparent',
    type: 'textNote',
    title: 'Today Focus',
    mode: 'checklist',
    content: '',
    checklist: [
      { id: 'c1', text: 'Verify desktop checkbox clicking', checked: true },
      { id: 'c2', text: 'Test F8 & Escape shortcuts', checked: false },
      { id: 'c3', text: 'Review transparent card contrast', checked: false },
    ],
    collapsed: false,
    pinned: false,
    typography: {
      fontFamily: 'Segoe UI Variable, Segoe UI, sans-serif',
      fontSize: 14,
      color: '#F3F4F6',
      fontWeight: 400,
    },
    stickyStyle: { backgroundColor: 'transparent', cornerRadius: 12 },
    dimensions: { x: 80, y: 90, width: 280, height: 236 },
    zIndex: 1,
  },
  {
    id: 'demo-amber',
    type: 'textNote',
    title: 'Groceries',
    mode: 'checklist',
    content: '',
    checklist: [
      { id: 'c4', text: 'Sparkling water', checked: true },
      { id: 'c5', text: 'Coffee beans', checked: false },
    ],
    collapsed: false,
    pinned: false,
    typography: {
      fontFamily: 'Segoe UI Variable, Segoe UI, sans-serif',
      fontSize: 14,
      color: '#1F2328',
      fontWeight: 400,
    },
    stickyStyle: { backgroundColor: '#FEF3C7', cornerRadius: 12 },
    dimensions: { x: 400, y: 90, width: 260, height: 210 },
    zIndex: 2,
  },
];

const rootEl = document.getElementById('checklistsRoot') as HTMLElement;
const srStatusEl = document.getElementById('srStatus') as HTMLElement | null;

let notes: TextNoteElement[] = [];
let openComposerNoteId: string | null = null;
let saveQueue: Promise<void> = Promise.resolve();
let regionTimerId: number | null = null;
let configuredTheme: 'dark' | 'light' | 'auto' = 'auto';

function isTauriRuntime(): boolean {
  return '__TAURI_INTERNALS__' in window;
}

function applyWidgetTheme(theme: 'dark' | 'light' | 'auto'): void {
  configuredTheme = theme;
  const resolved =
    theme === 'auto'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : theme;
  document.documentElement.dataset.theme = resolved;
}

function announce(msg: string): void {
  if (!srStatusEl) return;
  srStatusEl.textContent = msg;
  window.setTimeout(() => {
    if (srStatusEl.textContent === msg) srStatusEl.textContent = '';
  }, 1200);
}

function syncRegionsNow(): void {
  if (!isTauriRuntime()) return;
  const dpr = window.devicePixelRatio || 1;
  const cards = rootEl.querySelectorAll<HTMLElement>('.widget-card');
  const regions: OverlayCardRegion[] = [];
  cards.forEach((card) => {
    const rect = card.getBoundingClientRect();
    const xCss = rect.width > 0 ? rect.left : Number.parseFloat(card.style.left || '0');
    const yCss = rect.height > 0 ? rect.top : Number.parseFloat(card.style.top || '0');
    const wCss = rect.width > 0 ? rect.width : Number.parseFloat(card.style.width || '0');
    const hCss = rect.height > 0 ? rect.height : Number.parseFloat(card.style.height || '0');
    if (wCss <= 0 || hCss <= 0) return;
    const radiusCss = Number.parseFloat(card.dataset.radius || '12');
    regions.push({
      x: Math.round(xCss * dpr),
      y: Math.round(yCss * dpr),
      width: Math.round(wCss * dpr),
      height: Math.round(hCss * dpr),
      radius: Math.round((Number.isFinite(radiusCss) ? radiusCss : 12) * dpr),
    });
  });
  syncChecklistOverlayRegions(regions).catch((err) => {
    console.warn('Failed to sync checklist overlay regions:', err);
  });
}

function scheduleRegionSync(): void {
  if (!isTauriRuntime()) return;
  if (regionTimerId !== null) {
    window.clearTimeout(regionTimerId);
  }
  syncRegionsNow();
  regionTimerId = window.setTimeout(() => {
    regionTimerId = null;
    syncRegionsNow();
  }, 16);
}

function queuePersistNote(note: TextNoteElement): void {
  note.content = serializeChecklistToText(note.checklist || []);
  const snapshot = structuredClone(note);
  if (!isTauriRuntime()) return;
  saveQueue = saveQueue
    .then(async () => {
      await patchChecklistNotes([snapshot]);
    })
    .catch((err) => {
      console.error('Failed to persist checklist note change:', err);
    });
}

function isDarkTextColor(color: string): boolean {
  return ['#1b1b1f', '#1f2328', '#163020', '#0f2942', '#2e1a47', '#000000'].includes(
    (color || '').toLowerCase()
  );
}

function renderCard(note: TextNoteElement): HTMLElement {
  const bg = note.stickyStyle?.backgroundColor || '#23252C';
  const isTransparent = !bg || bg === 'transparent';
  const radius = note.stickyStyle?.cornerRadius ?? 12;
  const textColor = note.typography?.color || '#F3F4F6';
  const items = note.checklist || [];
  const total = items.length;
  const done = items.filter((it) => it.checked).length;

  const card = document.createElement('section');
  card.className = 'widget-card';
  card.dataset.noteId = note.id;
  card.dataset.radius = String(radius);
  card.setAttribute('aria-label', note.title?.trim() || 'Desktop checklist');

  card.classList.toggle('is-transparent', isTransparent);
  card.classList.toggle('is-collapsed', !!note.collapsed);
  card.classList.toggle('dark-text-on-transparent', isTransparent && isDarkTextColor(textColor));
  card.classList.toggle('light-sticky-card', !isTransparent && isLightStickyBg(bg));

  card.style.left = `${note.dimensions.x}px`;
  card.style.top = `${note.dimensions.y}px`;
  card.style.width = `${note.dimensions.width}px`;
  card.style.height = note.collapsed ? `${COLLAPSED_HEIGHT}px` : `${note.dimensions.height}px`;
  card.style.zIndex = String(note.zIndex || 1);
  card.style.borderRadius = `${radius}px`;
  card.style.color = textColor;
  if (!isTransparent) {
    card.style.backgroundColor = bg;
  }

  // Header
  const header = document.createElement('div');
  header.className = 'widget-header';

  const headerLeft = document.createElement('div');
  headerLeft.className = 'widget-header-left';

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'widget-icon-btn';
  collapseBtn.title = note.collapsed ? 'Expand checklist' : 'Collapse checklist';
  collapseBtn.setAttribute('aria-label', collapseBtn.title);
  collapseBtn.setAttribute('aria-expanded', String(!note.collapsed));
  collapseBtn.innerHTML = note.collapsed
    ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>'
    : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
  collapseBtn.addEventListener('click', () => {
    note.collapsed = !note.collapsed;
    if (note.collapsed && openComposerNoteId === note.id) {
      openComposerNoteId = null;
    }
    queuePersistNote(note);
    renderCards();
  });

  const titleEl = document.createElement('span');
  titleEl.className = 'widget-title';
  titleEl.textContent = note.title?.trim() || 'Checklist';

  const badgeEl = document.createElement('span');
  badgeEl.className = `widget-progress-badge ${total > 0 && done === total ? 'all-done' : ''}`;
  badgeEl.textContent = `${done}/${total}`;
  if (total === 0) {
    badgeEl.style.display = 'none';
  }

  headerLeft.appendChild(collapseBtn);
  headerLeft.appendChild(titleEl);
  headerLeft.appendChild(badgeEl);

  const headerActions = document.createElement('div');
  headerActions.className = 'widget-header-actions';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'widget-icon-btn';
  editBtn.title = 'Edit layout in Studio Mode (F8)';
  editBtn.setAttribute('aria-label', 'Edit checklist in Studio Mode');
  editBtn.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
  editBtn.addEventListener('click', () => {
    if (isTauriRuntime()) {
      toggleMode('edit').catch((err) => console.warn('Failed to open Edit Mode:', err));
    }
  });
  headerActions.appendChild(editBtn);

  header.appendChild(headerLeft);
  header.appendChild(headerActions);
  card.appendChild(header);

  // Body
  const body = document.createElement('div');
  body.className = 'widget-body';
  body.style.fontFamily = note.typography?.fontFamily || 'Segoe UI Variable, Segoe UI, sans-serif';
  body.style.fontSize = `${note.typography?.fontSize || 14}px`;

  const track = document.createElement('div');
  track.className = 'widget-progress-track';
  const fill = document.createElement('div');
  fill.className = 'widget-progress-fill';
  fill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`;
  track.appendChild(fill);
  body.appendChild(track);

  const listEl = document.createElement('div');
  listEl.className = 'widget-checklist-items';
  listEl.setAttribute('role', 'list');

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'widget-empty-msg';
    empty.textContent = 'No tasks yet';
    listEl.appendChild(empty);
  } else {
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `widget-check-row ${item.checked ? 'checked' : ''}`;
      row.setAttribute('role', 'listitem');

      const inputId = `chk-${note.id}-${item.id}`;
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = inputId;
      checkbox.className = 'widget-check-input';
      checkbox.checked = !!item.checked;
      checkbox.setAttribute('aria-label', item.text ? `Toggle "${item.text}"` : 'Toggle task');

      const label = document.createElement('label');
      label.className = 'widget-check-label';
      label.htmlFor = inputId;
      label.textContent = item.text || 'Untitled task';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'widget-check-del';
      delBtn.title = 'Remove item';
      delBtn.setAttribute('aria-label', `Remove "${item.text || 'item'}"`);
      delBtn.innerHTML =
        '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

      checkbox.addEventListener('change', () => {
        item.checked = checkbox.checked;
        row.classList.toggle('checked', item.checked);
        const nowDone = items.filter((i) => i.checked).length;
        const pct = items.length > 0 ? Math.round((nowDone / items.length) * 100) : 0;
        fill.style.width = `${pct}%`;
        badgeEl.textContent = `${nowDone}/${items.length}`;
        badgeEl.classList.toggle('all-done', items.length > 0 && nowDone === items.length);
        clearDoneBtn.classList.toggle('hidden', nowDone === 0);
        clearDoneBtn.textContent = `Clear done (${nowDone})`;
        announce(
          `${item.checked ? 'Checked' : 'Unchecked'} ${item.text || 'item'}. ${nowDone} of ${items.length} done.`
        );
        queuePersistNote(note);
      });

      delBtn.addEventListener('click', () => {
        items.splice(idx, 1);
        note.checklist = items;
        queuePersistNote(note);
        renderCards();
      });

      row.appendChild(checkbox);
      row.appendChild(label);
      row.appendChild(delBtn);
      listEl.appendChild(row);
    });
  }

  body.appendChild(listEl);

  // Add-item composer
  const composer = document.createElement('form');
  composer.className = `widget-add-composer ${openComposerNoteId === note.id ? '' : 'hidden'}`;
  const newInput = document.createElement('input');
  newInput.type = 'text';
  newInput.className = 'widget-new-item-input';
  newInput.placeholder = 'New task...';
  newInput.setAttribute('aria-label', 'New task text');
  newInput.autocomplete = 'off';

  const addSubmitBtn = document.createElement('button');
  addSubmitBtn.type = 'submit';
  addSubmitBtn.className = 'widget-composer-save';
  addSubmitBtn.textContent = 'Add';

  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = newInput.value.trim();
    if (!val) {
      openComposerNoteId = null;
      renderCards();
      return;
    }
    const newItem: ChecklistItem = { id: generateUUID(), text: val, checked: false };
    note.checklist = [...(note.checklist || []), newItem];
    queuePersistNote(note);
    openComposerNoteId = note.id;
    renderCards(true);
  });

  newInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      openComposerNoteId = null;
      renderCards();
    }
  });

  composer.appendChild(newInput);
  composer.appendChild(addSubmitBtn);
  body.appendChild(composer);

  // Footer
  const footer = document.createElement('div');
  footer.className = `widget-footer ${openComposerNoteId === note.id ? 'hidden' : ''}`;

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'widget-footer-btn';
  addBtn.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add item</span>';
  addBtn.addEventListener('click', () => {
    openComposerNoteId = note.id;
    renderCards(true);
  });

  const clearDoneBtn = document.createElement('button');
  clearDoneBtn.type = 'button';
  clearDoneBtn.className = `widget-footer-btn ${done === 0 ? 'hidden' : ''}`;
  clearDoneBtn.textContent = `Clear done (${done})`;
  clearDoneBtn.addEventListener('click', () => {
    note.checklist = (note.checklist || []).filter((it) => !it.checked);
    queuePersistNote(note);
    renderCards();
  });

  footer.appendChild(addBtn);
  footer.appendChild(clearDoneBtn);
  body.appendChild(footer);

  card.appendChild(body);
  return card;
}

function renderCards(focusComposer: boolean = false): void {
  rootEl.innerHTML = '';
  const checklists = [...notes]
    .filter((n) => n.mode === 'checklist')
    .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

  for (const note of checklists) {
    rootEl.appendChild(renderCard(note));
  }

  if (focusComposer && openComposerNoteId) {
    const input = rootEl.querySelector<HTMLInputElement>(
      `.widget-card[data-note-id="${CSS.escape(openComposerNoteId)}"] .widget-new-item-input`
    );
    input?.focus();
  }

  scheduleRegionSync();
}

async function reloadFromBackend(): Promise<void> {
  if (!isTauriRuntime()) {
    rootEl.classList.add('browser-preview');
    notes = structuredClone(DEMO_PREVIEW_NOTES);
    applyWidgetTheme('dark');
    renderCards();
    return;
  }

  try {
    const [canvasRes, settingsRes] = await Promise.all([loadCanvas(), getSettings()]);
    applyWidgetTheme(settingsRes.settings.theme || 'auto');
    notes = (canvasRes.state.elements || []).filter(
      (el): el is TextNoteElement => el.type === 'textNote' && el.mode === 'checklist'
    );
    if (openComposerNoteId && !notes.some((n) => n.id === openComposerNoteId)) {
      openComposerNoteId = null;
    }
    renderCards();
  } catch (err) {
    console.error('Failed to load checklists for desktop widget:', err);
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  const themeMediaQuery = window.matchMedia('(prefers-color-scheme: light)');
  themeMediaQuery.addEventListener('change', () => applyWidgetTheme(configuredTheme));

  window.addEventListener('resize', scheduleRegionSync);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleRegionSync();
  });
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    const isInput = !!(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
    if (!isInput && e.key === 'F8' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      if (isTauriRuntime()) {
        toggleMode('edit').catch((err) => console.warn('Failed to switch to Edit Mode:', err));
      }
    }
  });

  if (isTauriRuntime()) {
    await onSyncChecklists(() => {
      void reloadFromBackend();
    });
  }

  await reloadFromBackend();
});
