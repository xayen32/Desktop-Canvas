# Desktop Canvas 🎨

<p align="center">
  <img src="assets/app-icon.png" alt="Desktop Canvas Logo" width="120" height="120" />
</p>

<p align="center">
  <strong>Your interactive desktop whiteboard & note scratchpad for Windows</strong><br>
  A lightweight app designed for students to take notes, work through problems, and sketch ideas directly on their screen.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6?logo=windows&logoColor=white" alt="Platform" />
  <img src="https://img.shields.io/badge/Framework-Tauri%20v2-24C8DB?logo=tauri&logoColor=white" alt="Tauri" />
  <img src="https://img.shields.io/badge/Language-Rust%20%2B%20TypeScript-DEA584?logo=rust&logoColor=white" alt="Languages" />
</p>

---

## 📥 Download & Install

Get the latest installer from the **[Releases](https://github.com/xayen32/Desktop-Canvas/releases)** page:

1. Download **`Desktop-Canvas_1.0.0_x64-setup.exe`**.
2. Run the installer. It installs per-user into your AppData without requiring administrator privileges or UAC prompts.
3. *Note on Windows SmartScreen:* Because this open-source build is unsigned, Windows SmartScreen may show a prompt on first launch. Click **More info** → **Run anyway**.

---

## What is Desktop Canvas?

**Desktop Canvas** turns your computer screen into an instant scratchpad. Whenever you're watching online lectures, studying textbooks, or doing practice problems, you don't need to open bulky drawing apps or look away from your screen.

With one quick shortcut, you can draw over whatever you're working on. When you're done, switch back to desktop mode: your notes stay neatly pinned to your desktop wallpaper in the background so you never lose them, while your mouse clicks right through to your normal apps!

---

## 🌟 Student-Friendly Features

- ✏️ **Smooth Pen & Highlighter**:
  - Draw natural math formulas, underline text, and sketch physics diagrams.
  - Supports digital stylus pens with automatic eraser tip detection.
  - Automatically remembers your favorite colors, widths, and toolbar position.
- 📝 **Sticky Notes**:
  - Triple-click anywhere (or use the toolbar button) to drop a colorful sticky note.
  - Great for formula reminders, daily study to-do lists, and lecture summaries.
  - Move, resize, and style them with multiple pastel colors.
- 🖼️ **Paste Lecture Slides & Diagrams**:
  - Take a screenshot of a diagram or textbook problem and press `Ctrl + V` to paste it right onto your canvas.
  - Drag and drop images directly from your folders.
  - Move, scale, and rotate images with clean on-screen handles.
- 📸 **Export as PNG**:
  - Export your complete composite canvas snapshot directly to your `Pictures\Desktop Canvas\` folder with one click.
- 🖥️ **Live Wallpaper Mode**:
  - Hit `F8` or `Ctrl + Alt + D` to minimize the drawing tools and bake your notes into your desktop wallpaper.
  - Fully click-through: you can click all your regular desktop icons, open your browser, and write code while your notes stay visible in the background.
  - Restoring your original Windows wallpaper is always one click away from the system tray menu.
- 🎨 **Customizable Canvas Backgrounds**:
  - Pick clean dark gradients, subtle dot grids, solid colors, or your own study wallpapers.

---

## ⌨️ Helpful Shortcuts

| Shortcut | What It Does |
| :--- | :--- |
| **`F8`** (Default) | Primary global shortcut to toggle between Edit Mode and Wallpaper Mode |
| **`Ctrl + Alt + D`** (Secondary) | Configurable secondary global shortcut to toggle modes |
| **Triple Click Canvas** | Create a new Sticky Note where you clicked |
| **`Ctrl + V`** | Paste an image or copied ink strokes from your clipboard |
| **`Ctrl + Z`** / **`Ctrl + Y`** | Full scene Undo / Redo (drawings, images, and notes) |
| **`Delete`** | Remove selected note, image, or ink stroke |
| **`Escape`** | Deselect active tool / Exit back to desktop |

---

## 🛠️ Build from Source

### Prerequisites
- **Windows 10 or 11**
- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://www.rust-lang.org/tools/install) & C++ Build Tools (required by Tauri)

### 1. Install Dependencies
Run the included bootstrap script in PowerShell:
```powershell
./scripts/bootstrap.ps1
```

### 2. Start in Development Mode
```powershell
npm run dev
```

Or run in windowed test mode:
```powershell
npm run dev:windowed
```

### 3. Build the Windows Installer
```powershell
npm run build
```
The finished NSIS installer will be generated in `src-tauri/target/release/bundle/nsis/`.
