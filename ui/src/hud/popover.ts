export interface PopoverOptions {
  anchorEl: HTMLElement;
  content: HTMLElement;
  ariaLabel?: string;
  onClose?: () => void;
}

export class Popover {
  private element: HTMLElement;
  private anchorEl: HTMLElement;
  private onClose?: () => void;
  private handleDocumentPointerDown: (e: PointerEvent) => void;
  private handleKeyDown: (e: KeyboardEvent) => void;
  private handleResize: () => void;
  private closed: boolean = false;
  private mountTimer: number | null = null;

  constructor(options: PopoverOptions) {
    this.anchorEl = options.anchorEl;
    this.onClose = options.onClose;

    this.element = document.createElement('div');
    this.element.className = 'hud-popover';
    this.element.setAttribute('role', 'dialog');
    if (options.ariaLabel) {
      this.element.setAttribute('aria-label', options.ariaLabel);
    }
    this.element.appendChild(options.content);

    this.handleDocumentPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (!this.element.contains(target) && !this.anchorEl.contains(target)) {
        this.close();
      }
    };

    this.handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    };

    this.handleResize = () => {
      this.reposition();
    };

    this.mount();
  }

  public getContentElement(): HTMLElement {
    return this.element;
  }

  private mount(): void {
    document.body.appendChild(this.element);
    this.reposition();

    this.mountTimer = window.setTimeout(() => {
      this.mountTimer = null;
      if (this.closed) return;
      document.addEventListener('pointerdown', this.handleDocumentPointerDown, true);
      document.addEventListener('keydown', this.handleKeyDown, true);
      window.addEventListener('resize', this.handleResize);
    }, 10);
  }

  public reposition(): void {
    if (this.closed) return;
    const anchorRect = this.anchorEl.getBoundingClientRect();
    const popoverRect = this.element.getBoundingClientRect();
    const margin = 8;
    const pad = 12;

    let top = anchorRect.bottom + margin;
    let left = anchorRect.left + anchorRect.width / 2 - popoverRect.width / 2;

    const maxLeft = Math.max(pad, window.innerWidth - popoverRect.width - pad);
    left = Math.max(pad, Math.min(maxLeft, left));

    if (top + popoverRect.height > window.innerHeight - pad) {
      const flippedTop = anchorRect.top - popoverRect.height - margin;
      if (flippedTop >= pad) {
        top = flippedTop;
      } else {
        top = Math.max(pad, window.innerHeight - popoverRect.height - pad);
      }
    }

    this.element.style.top = `${Math.round(top)}px`;
    this.element.style.left = `${Math.round(left)}px`;
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.mountTimer !== null) {
      clearTimeout(this.mountTimer);
      this.mountTimer = null;
    }
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true);
    document.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('resize', this.handleResize);
    if (this.element.parentElement) {
      this.element.parentElement.removeChild(this.element);
    }
    if (this.onClose) {
      this.onClose();
    }
  }
}
