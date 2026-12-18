import { BackdropRenderer } from '../canvas/backdrop';
import { getAssetBlobUrl, importImage, loadAssetImage, updateSettings } from '../ipc-client';
import { DisplayTopology, SettingsSchema } from '../types/schema';

export interface SetupWizardOptions {
  container: HTMLElement;
  initialSettings: SettingsSchema;
  topology?: DisplayTopology;
  backdropRenderer: BackdropRenderer;
  onComplete: (updatedSettings: SettingsSchema) => void;
  onCancel?: () => void;
}

export class SetupWizard {
  private container: HTMLElement;
  private currentStep: number = 1;
  private totalSteps: number = 4;
  private settings: SettingsSchema;
  private topology?: DisplayTopology;
  private backdropRenderer: BackdropRenderer;
  private onComplete: (updatedSettings: SettingsSchema) => void;
  private onCancel?: () => void;

  constructor(options: SetupWizardOptions) {
    this.container = options.container;
    this.settings = JSON.parse(JSON.stringify(options.initialSettings));
    this.topology = options.topology;
    this.backdropRenderer = options.backdropRenderer;
    this.onComplete = options.onComplete;
    this.onCancel = options.onCancel;
    this.render();
  }

  public cancel(): void {
    if (this.settings.firstRunCompleted && this.onCancel) {
      this.onCancel();
    } else {
      void this.finishWizard();
    }
  }

  public render(): void {
    this.container.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'wizard-card';

    const header = document.createElement('div');
    header.className = 'wizard-header';

    const stepDots = document.createElement('div');
    stepDots.className = 'step-indicator';
    for (let i = 1; i <= this.totalSteps; i++) {
      const dot = document.createElement('span');
      dot.className = `step-dot ${i === this.currentStep ? 'active' : ''} ${i < this.currentStep ? 'completed' : ''}`;
      stepDots.appendChild(dot);
    }

    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'btn-text';
    actionBtn.innerText = this.settings.firstRunCompleted ? '✕ Close' : 'Skip';
    actionBtn.title = this.settings.firstRunCompleted ? 'Close without saving' : 'Skip Setup';
    actionBtn.onclick = () => this.cancel();

    header.appendChild(stepDots);
    header.appendChild(actionBtn);
    card.appendChild(header);

    const body = document.createElement('div');
    body.className = 'wizard-body';

    switch (this.currentStep) {
      case 1:
        this.renderStepTheme(body);
        break;
      case 2:
        this.renderStepBackdrop(body);
        break;
      case 3:
        this.renderStepStartup(body);
        break;
      case 4:
        this.renderStepFinish(body);
        break;
    }
    card.appendChild(body);

    const footer = document.createElement('div');
    footer.className = 'wizard-footer';

    if (this.currentStep > 1) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn-secondary';
      backBtn.innerText = 'Back';
      backBtn.onclick = () => {
        this.currentStep--;
        this.render();
      };
      footer.appendChild(backBtn);
    } else {
      footer.appendChild(document.createElement('div'));
    }

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn-primary';
    nextBtn.innerText = this.currentStep === this.totalSteps ? 'Finish & Launch' : 'Next →';
    nextBtn.onclick = () => {
      if (this.currentStep === this.totalSteps) {
        this.finishWizard();
      } else {
        this.currentStep++;
        this.render();
      }
    };
    footer.appendChild(nextBtn);

    card.appendChild(footer);
    this.container.appendChild(card);
  }

  private renderStepTheme(body: HTMLElement): void {
    body.innerHTML = `
      <h2>Choose app theme</h2>
      <p class="wizard-desc">Select the theme for toolbar chrome, HUD panels, and system popovers.</p>
      <div class="options-grid">
        <button type="button" class="theme-card ${this.settings.theme === 'dark' ? 'selected' : ''}" data-theme="dark">
          <div class="theme-preview dark-theme-preview" aria-hidden="true">
            <div class="sample-hud dark-hud"></div>
          </div>
          <span>Dark Theme (Recommended)</span>
        </button>
        <button type="button" class="theme-card ${this.settings.theme === 'light' ? 'selected' : ''}" data-theme="light">
          <div class="theme-preview light-theme-preview" aria-hidden="true">
            <div class="sample-hud light-hud"></div>
          </div>
          <span>Light Theme</span>
        </button>
        <button type="button" class="theme-card ${this.settings.theme === 'auto' ? 'selected' : ''}" data-theme="auto">
          <div class="theme-preview auto-theme-preview" aria-hidden="true">
            <div class="sample-hud auto-hud"></div>
          </div>
          <span>Follow Windows Theme</span>
        </button>
      </div>
    `;

    body.querySelectorAll('.theme-card').forEach((el) => {
      el.addEventListener('click', () => {
        const theme = (el as HTMLElement).dataset.theme as 'dark' | 'light' | 'auto';
        this.settings.theme = theme;
        if (theme === 'auto') {
          const isLight = window.matchMedia('(prefers-color-scheme: light)').matches;
          document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
        } else {
          document.documentElement.setAttribute('data-theme', theme);
        }
        this.render();
      });
    });
  }

  private renderStepBackdrop(body: HTMLElement): void {
    const backdrop = this.settings.backdrop;
    const isImage = backdrop.type === 'image';
    const imagePreviewSrc =
      (backdrop.image?.assetHash ? getAssetBlobUrl(backdrop.image.assetHash) : null) ||
      backdrop.image?.dataUrl ||
      '';

    body.innerHTML = `
      <h2>Select desktop backdrop</h2>
      <p class="wizard-desc">Customize your background color, gradient, image, and grid overlay.</p>
      <div class="backdrop-controls">
        <div class="segmented-control">
          <button class="seg-btn ${backdrop.type === 'gradient' ? 'active' : ''}" data-type="gradient">Gradient</button>
          <button class="seg-btn ${backdrop.type === 'solid' ? 'active' : ''}" data-type="solid">Solid Color</button>
          <button class="seg-btn ${isImage ? 'active' : ''}" data-type="image">Custom Image</button>
        </div>

        ${
          isImage
            ? `
          <div class="wizard-image-upload" style="display: flex; flex-direction: column; gap: 12px; margin-bottom: 16px;">
            <div style="display: flex; align-items: center; gap: 12px;">
              ${
                imagePreviewSrc
                  ? `<img src="${imagePreviewSrc}" style="width: 80px; height: 50px; object-fit: cover; border-radius: var(--radius-sm); border: 1px solid var(--border-subtle);" />`
                  : ''
              }
              <label class="btn-secondary" style="cursor: pointer; display: inline-block;">
                <input type="file" id="wizardImageInput" accept="image/*" style="display: none;" />
                <span>${imagePreviewSrc ? 'Replace Image...' : 'Choose Image File...'}</span>
              </label>
            </div>
          </div>
        `
            : `
          <div class="preset-swatches">
            <div class="swatch-label">Backdrop Presets:</div>
            <div class="swatches-row">
              <button class="swatch-preset" data-bg="gradient-dark" title="Obsidian Night" style="background: linear-gradient(135deg, #18191C, #282A2E);"></button>
              <button class="swatch-preset" data-bg="gradient-blue" title="Deep Azure" style="background: linear-gradient(135deg, #0F172A, #1E293B, #0F3854);"></button>
              <button class="swatch-preset" data-bg="gradient-sunset" title="Twilight Studio" style="background: linear-gradient(135deg, #1F1D2B, #3B2A4A, #1A1A2E);"></button>
              <button class="swatch-preset" data-bg="solid-dark" title="Charcoal Solid" style="background: #1E1F22;"></button>
              <button class="swatch-preset" data-bg="solid-midnight" title="Midnight Navy" style="background: #0B0F19;"></button>
            </div>
          </div>
        `
        }

        <div class="overlay-toggle-group">
          <div class="swatch-label">Grid / Alignment Overlay:</div>
          <div class="overlay-buttons">
            <button class="btn-chip ${backdrop.overlay?.kind === 'none' ? 'active' : ''}" data-overlay="none">None</button>
            <button class="btn-chip ${backdrop.overlay?.kind === 'grid' ? 'active' : ''}" data-overlay="grid">Grid (32px)</button>
            <button class="btn-chip ${backdrop.overlay?.kind === 'dots' ? 'active' : ''}" data-overlay="dots">Dot Matrix</button>
          </div>
        </div>
      </div>
    `;

    body.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = (btn as HTMLElement).dataset.type as 'solid' | 'gradient' | 'image';
        this.settings.backdrop.type = type;
        if (type === 'solid' && !this.settings.backdrop.solid) {
          this.settings.backdrop.solid = { color: '#1E1F22' };
        }
        this.backdropRenderer.setBackdrop(this.settings.backdrop);
        this.render();
      });
    });

    const fileInput = body.querySelector('#wizardImageInput') as HTMLInputElement | null;
    if (fileInput) {
      fileInput.addEventListener('change', async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = async () => {
            const base64 = reader.result as string;
            try {
              const res = await importImage(base64, file.type || 'image/png');
              this.settings.backdrop.type = 'image';
              this.settings.backdrop.image = {
                assetHash: res.assetHash,
                fitMode: 'cover',
              };
              await loadAssetImage(res.assetHash);
              this.backdropRenderer.setBackdrop(this.settings.backdrop);
              this.render();
            } catch (err) {
              console.error('Failed to import wizard image:', err);
            }
          };
          reader.readAsDataURL(file);
        }
      });
    }

    body.querySelectorAll('.swatch-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bg = (btn as HTMLElement).dataset.bg;
        if (bg === 'gradient-dark') {
          this.settings.backdrop.type = 'gradient';
          this.settings.backdrop.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#18191C' }, { offset: 1, color: '#282A2E' }],
          };
        } else if (bg === 'gradient-blue') {
          this.settings.backdrop.type = 'gradient';
          this.settings.backdrop.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#0F172A' }, { offset: 0.5, color: '#1E293B' }, { offset: 1, color: '#0F3854' }],
          };
        } else if (bg === 'gradient-sunset') {
          this.settings.backdrop.type = 'gradient';
          this.settings.backdrop.gradient = {
            kind: 'linear',
            angleDegrees: 135,
            stops: [{ offset: 0, color: '#1F1D2B' }, { offset: 0.5, color: '#3B2A4A' }, { offset: 1, color: '#1A1A2E' }],
          };
        } else if (bg === 'solid-dark') {
          this.settings.backdrop.type = 'solid';
          this.settings.backdrop.solid = { color: '#1E1F22' };
        } else if (bg === 'solid-midnight') {
          this.settings.backdrop.type = 'solid';
          this.settings.backdrop.solid = { color: '#0B0F19' };
        }
        this.backdropRenderer.setBackdrop(this.settings.backdrop);
        this.render();
      });
    });

    body.querySelectorAll('[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = (btn as HTMLElement).dataset.overlay as 'none' | 'grid' | 'dots';
        if (!this.settings.backdrop.overlay) {
          this.settings.backdrop.overlay = { kind: 'none', spacing: 32, opacity: 0.15 };
        }
        this.settings.backdrop.overlay.kind = kind;
        this.backdropRenderer.setBackdrop(this.settings.backdrop);
        this.render();
      });
    });
  }

  private renderStepStartup(body: HTMLElement): void {
    const monitorsHtml =
      this.topology && this.topology.monitors.length > 0
        ? `
          <div class="monitor-preview-box" style="margin-top: 14px; padding: 12px 14px;">
            <div class="monitor-list-title">Detected Displays (${this.topology.monitors.length})</div>
            <div class="monitor-arrangement">
              ${this.topology.monitors
                .map(
                  (m, idx) => `
                  <div class="monitor-chip ${m.isPrimary ? 'primary' : ''}">
                    <span class="mon-screen">Display ${idx + 1}${m.isPrimary ? ' (Primary)' : ''}</span>
                    <span class="mon-label">${m.width}×${m.height} · ${Math.round(m.scaleFactor * 100)}%</span>
                  </div>
                `
                )
                .join('')}
            </div>
          </div>
        `
        : '';

    body.innerHTML = `
      <h2>Startup & Global Shortcuts</h2>
      <p class="wizard-desc">Configure system startup behaviour and quick toggle shortcuts.</p>
      <div class="options-group">
        <label class="radio-card ${this.settings.autostart ? 'selected' : ''}" style="cursor: pointer; display: flex; align-items: flex-start; gap: 12px;">
          <input type="checkbox" id="wizardAutostartCheck" ${this.settings.autostart ? 'checked' : ''} style="margin-top: 4px;" />
          <div class="radio-content">
            <strong>Start Desktop Canvas with Windows</strong>
            <span>Launch silently into wallpaper mode at system boot without opening distracting windows.</span>
          </div>
        </label>
      </div>
      <div class="monitor-preview-box" style="margin-top: 14px; padding: 14px 16px;">
        <div class="monitor-list-title">Configured Global Shortcuts</div>
        <div style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px;">
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px;">
            <span>Primary Toggle Shortcut:</span>
            <code style="background: rgba(0, 0, 0, 0.35); padding: 3px 8px; border-radius: 4px; font-weight: 600; color: var(--accent-primary);">${this.settings.hotkey || 'F8'}</code>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px;">
            <span>Secondary Shortcut:</span>
            <code style="background: rgba(0, 0, 0, 0.35); padding: 3px 8px; border-radius: 4px; font-weight: 600; color: var(--accent-primary);">${this.settings.hotkeySecondary || 'None'}</code>
          </div>
        </div>
        <p class="wizard-note" style="margin-top: 10px;">You can customize global shortcuts anytime in the Canvas toolbar popover.</p>
      </div>
      ${monitorsHtml}
    `;

    const autostartCheck = body.querySelector('#wizardAutostartCheck') as HTMLInputElement | null;
    if (autostartCheck) {
      autostartCheck.addEventListener('change', () => {
        this.settings.autostart = autostartCheck.checked;
        this.render();
      });
    }
  }

  private renderStepFinish(body: HTMLElement): void {
    body.innerHTML = `
      <h2>Ready to initialize canvas</h2>
      <p class="wizard-desc">Your desktop whiteboard workspace is configured and ready to use.</p>
      <div class="summary-list">
        <div class="summary-row">
          <span class="summary-label">App Theme:</span>
          <span class="summary-value">${this.settings.theme.toUpperCase()}</span>
        </div>
        <div class="summary-row">
          <span class="summary-label">Desktop Backdrop:</span>
          <span class="summary-value">${this.settings.backdrop.type.toUpperCase()} (${this.settings.backdrop.overlay?.kind !== 'none' ? this.settings.backdrop.overlay?.kind : 'No overlay'})</span>
        </div>
        <div class="summary-row">
          <span class="summary-label">Start with Windows:</span>
          <span class="summary-value">${this.settings.autostart ? 'Enabled (silent)' : 'Disabled'}</span>
        </div>
        <div class="summary-row">
          <span class="summary-label">Global Toggle Hotkeys:</span>
          <span class="summary-value"><code>${this.settings.hotkey || 'F8'}</code>${this.settings.hotkeySecondary ? ` / <code>${this.settings.hotkeySecondary}</code>` : ''}</span>
        </div>
      </div>
      <p class="wizard-note">Press <code>${this.settings.hotkey || 'F8'}</code> at any time or click the system tray icon to switch between Wallpaper and Edit Mode.</p>
    `;
  }

  private async finishWizard(): Promise<void> {
    this.settings.firstRunCompleted = true;
    try {
      const res = await updateSettings(this.settings);
      this.settings = res.settings;
    } catch (e) {
      console.warn('Settings save fallback (browser preview mode):', e);
    }
    this.onComplete(this.settings);
  }
}
