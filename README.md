# CubePilot — camera Rubik's cube solver

Scan your cube with the webcam, get a ~20-move Kociemba solution, and follow it on an animated 3D cube.

## Project structure

```
cubepilot/
├── index.html          page structure (scan / review / solve steps)
├── css/
│   └── styles.css      all styling
└── js/
    ├── app.js          the app: camera scanning, colour classification,
    │                   review UI, validation, solver calls, Three.js 3D cube
    └── vendor/
        ├── cube.js     cubejs — cube model (MIT, github.com/ldez/cubejs)
        └── solve.js    cubejs — Kociemba two-phase solver (MIT)
```

Three.js is loaded from CDN in `index.html`. Everything else is local (fonts use the OS system font stack).

## Run it

1. Install the Live Server extension in VS Code (Ctrl+Shift+X → search "Live Server" by Ritwick Dey → Install)
2. Right-click `index.html` in the file explorer → **Open with Live Server**
3. The app opens at `http://127.0.0.1:5500` in your browser

> **Don't open `index.html` directly** by double-clicking it — browsers block camera access on `file://` URLs so the webcam won't work. It must go through Live Server.

## Where things live in `app.js`

- `PLAN` — the 6-face scan order and hand-grip instructions
- `sampleCell()` — black-plastic-rejecting colour sampling (9 points per tile)
- `classify()` — matches every sticker to the nearest of your cube's 6 center colours
- `$('btnSolve').onclick` — validation (9 of each colour + round-trip check) and solving
- `buildFaceletDefs()` / `applyState()` — mapping of the 54-sticker state onto the 3D cubies
- `animateMove()` — layer-turn animation; state re-syncs from the solver model after each move
