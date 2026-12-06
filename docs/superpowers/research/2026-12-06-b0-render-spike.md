# B0 spike — hidden render window + `capturePage` (Electron 45.6.1)

Date 2026-12-06. Electron 45.6.1 / Chromium 156.0.8078.129, Windows 11, RTX 3060 (1920×1080 display). Spike app lived in the
OS temp dir (outside the repo) and ran on the repo's `node_modules/electron`. Every run was a fresh process that quit itself;
the page was a raw-WebGL scene (3 animated coloured quads on navy) beside DOM text. Pixel checks: navy/red/green/yellow all
present in the canvas half, no transparent or black pixels, ink in the text half. 19 measured runs; PNGs inspected too.

## Answer

**Yes.** A `show:false` window renders WebGL and DOM text correctly and `capturePage({ stayHidden: true })` returns the right
pixels, with the GPU on **and** off. It never became visible or focused.

## Findings

| Question | Answer | Evidence |
|---|---|---|
| GPU on (default): correct image? | Yes | 1280×800, bg 85 %, red/green/yellow present, 0 transparent, ink 2.3 %; renderer `ANGLE (NVIDIA RTX 3060, D3D11)` |
| Capture time | First 12–15 ms; steady median 7–9 ms, p95 10–13 ms | 1a/1b, 20 captures each |
| rAF while hidden | **~1 Hz** (2 frames / 2 s), with `backgroundThrottling` true **and** false. Not stopped, not 60 fps | 1a, 1b, and 2a–2d, 4a, 4b all 2 |
| Uncapped rAF | `--disable-frame-rate-limit` gave ~4000 fps (8004 frames / 2 s) — a CPU/GPU burner, not recommended | exploratory run |
| `--disable-gpu` / `app.disableHardwareAcceleration()` | WebGL still works, via ANGLE → **Microsoft Basic Render Driver (WARP/D3D11)**, no failure. Image correct; `gpu_compositing` disabled_software | 2a–2d: ok, first 8–10 ms, steady 5–7 ms (faster than GPU: no readback) |
| `paintWhenInitiallyHidden: false` | **Breaks capture**: `capturePage` rejects "Current display surface not available for capture"; frames 0 (with and without `stayHidden`) | 3a, 3b, 3d |
| Window 1280×800 at DSF 2 | Not available: hidden windows are clamped to the display work area (1904×993 px max here), so the page re-lays-out and the capture is not 2× | 3c, 6b |
| Capture size vs DPR | Capture is full device pixels; size follows the window, not a requested DSF, except OSR | 6a |
| Stale frame after state change | Drawing then capturing at once returns the **previous** frame. Re-capturing works on the 2nd try (~55–80 ms). Waiting for 2 in-page rAFs costs ~2 s (1 Hz) | `manual:false`, `poll tries 2`, `rafWaitMs≈2000` |
| Pool of 2 hidden windows, concurrent | No interference: each window returned its own bg colour, both ok; steady median 8.5/9.7 ms (GPU), 6.6/10.9 ms (WARP) | 4a, 4b |
| Memory (working set) | 1 window: 364 MB total (Browser 140, GPU 106, Utility 47, Tab 71). 2 windows: 462 MB, i.e. **≈ +100 MB/window** (Tab +80, rest shared). WARP: 371 → 518 MB | 1b vs 4a, 2b vs 4b |
| `offscreen: true` (OSR) | Works for WebGL with GPU, WARP and `--disable-gpu`. **Paints at 60 fps** (120 rAF / 2 s) so state changes reach the capture fast, but steady capture is slower (14–16 ms median, p95 22–25 ms), +180 MB. `offscreen:{deviceScaleFactor:2}` gives a true 2560×1600 capture (30 ms, 1.1 GB total) | 5a–5c, 6a |
| OSR still clamped? | Yes, to the work area (1920×1032) when asked for 2560×1600 at DSF 1 | 6c |
| `stayHidden: false` on a hidden window | Same correct image, window stayed hidden in this version, but the docs say it makes the page "visible"; keep `stayHidden: true` | 1a, 1b |

## Recommended recipe for B8(b)

```ts
const win = new BrowserWindow({
  show: false,                      // never call show/showInactive/focus/moveTop
  width: 1280, height: 800, useContentSize: true,   // stay ≤ display work area
  focusable: false, skipTaskbar: true,              // same as hidden-mode.ts
  paintWhenInitiallyHidden: true,   // REQUIRED: false makes capturePage reject
  webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,  // unchanged posture
    backgroundThrottling: false,    // harmless; made no measurable rAF difference
  },
});
await win.loadURL(/* player frame URL, same CSP as the app */);
// per shot: apply state via the test hook, draw synchronously, then:
async function shot() {
  let img;
  for (let i = 0; i < 5; i++) {                      // first capture may be the stale frame
    img = await win.webContents.capturePage(undefined, { stayHidden: true });
    if (await hook.stateCommitted()) break;          // e.g. hook returns the render id drawn
    await sleep(25);
  }
  return img;
}
```

- GPU stays **on** by default (real GPU, ~8 ms/shot). Fall back to `app.disableHardwareAcceleration()` (WARP, ~6 ms,
  correct) if the GPU process fails or `getGPUFeatureStatus().webgl !== "enabled"`; it needs no code change in the page.
- Do not rely on rAF for the capture clock: hidden rAF is 1 Hz. Have the player draw on demand from the test hook and
  confirm commit by comparing a render id, not by waiting for rAF.
- Pool of 2, one in-flight capture per window; budget ~100 MB per window plus ~300 MB shared.
- `zoom` shots: crop with `rect` at DSF 1, or use a dedicated OSR window with `offscreen:{deviceScaleFactor}` when real
  extra pixels are needed. Do not try to raise DSF on a normal hidden window.

## Risks

- `paintWhenInitiallyHidden: false` (or any "optimise hidden windows" tweak) silently turns captures into rejections.
- The stale-frame behaviour is easy to miss; B8(b) tests must assert the committed state in the image, not just non-blank.
- Windows are clamped to the work area, so 4K-class captures need OSR, which is 2× slower and heavier.
- OSR paints at 60 fps continuously; lower it with `webContents.setFrameRate` if used.
- Results are from one machine (NVIDIA, Windows). WARP fallback worked here; an AMD/Intel or remote-desktop box is untested.
- Capture stayed correct with a `--disable-gpu` run only because ANGLE falls back to WARP on Windows; it is not tested elsewhere.

## Proof that no window was ever visible

An external PowerShell watcher (`EnumWindows` + `IsWindowVisible` + `GetForegroundWindow`) sampled the whole Electron
process tree every ~230–440 ms (344 samples across the 19 listed runs, plus ~10 earlier exploratory runs, all `visible: 0`).
The spike waited for the watcher's ready flag before creating any window, so nothing was created unobserved.
- Windows seen: 6 top-level per run (8 with two windows), all **hidden**: `Chrome_WidgetWin_0/1`, `IME`,
  `Base_PowerMessageWindow`. **VISIBLE: 0** in every run. **Foreground samples in our tree: 0.**
- In process: `show` and `focus` events fired **0** times (only `ready-to-show`); `BrowserWindow.isVisible()` and
  `isFocused()` were false for every window at the end of every run.
- Limit: sampling can miss a sub-250 ms flash, which is why the in-process `show`/`focus` listeners were added.
- No devtools, no dialogs. After the spike, a process query found no Electron process running our spike; the only
  `electron.exe` processes left belong to other work in this checkout, which I did not start or touch.
