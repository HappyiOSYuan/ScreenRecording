# capture-check (spike)

Question: can a macOS screen recorder rely on Electron's built-in capture, or does it need a native Swift ScreenCaptureKit helper?

## Run
    npm install
    npm start        # `npm run check` = node --check on all JS

Click Run A / B / C / Run all. Outputs go to `results/` (report.md = Chinese summary, report.json = raw numbers, A-frame.png, A-crop.png, A.webm, ...).
During a run: put the mouse in the middle of the white area and keep still for the first seconds; in run A, after the sound plays, click 5 times (move the mouse first so mousemove rate can be measured).

## Permissions (macOS System Settings > Privacy & Security)
- Screen Recording: needed for capture. In dev the permission belongs to Electron.app (node_modules/electron/dist/Electron.app) or to the terminal app that launched it. Toggle it on, then fully restart the app.
- Accessibility: needed by uiohook-napi (global mouse hook). Same app(s) as above. Without it the UI shows "uiohook not started" and the report says so; Q3 cannot be measured.
Restart the app after granting either permission.

## Electron flags
`enable-features=MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride` is appended in main.js. These names come from Chromium, NOT from electron.d.ts (v45.8.0 mentions no such flag, and says `audio: 'loopback'` is Windows-only). I could not find the names as strings in the Electron binary, so they may be no-ops; unknown feature names are ignored. Remove them if you want a clean baseline.
The display-media handler calls `callback({ video, audio: 'loopback' })` and falls back to video-only if that throws.
