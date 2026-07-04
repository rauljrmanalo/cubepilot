# CubePilot — AI Rubik's Cube Solver

Point your webcam at your Rubik's cube, scan all 6 faces, and get a step-by-step solution guided by an animated 3D cube. Everything runs locally in your browser — no data is uploaded anywhere.

## What it does

- **Scans your cube** through the webcam, face by face, with a live guide grid
- **Reads black-body cubes** — ignores dark plastic and locks onto the coloured tiles only
- **Detects colours automatically** using your cube's own center stickers as reference, so it adapts to your room's lighting
- **Finds a short solution** using the Kociemba two-phase algorithm (the same method speedcube robots use) — typically ~20 moves
- **Guides you move by move** with plain-English descriptions ("Right face — clockwise ¼ turn") and an animated 3D cube that turns with you
- **Let's you go back** — the Back button physically un-turns the 3D cube if you lose your place
- **Manual sticker editor** — tap any misread sticker in the review screen to fix it before solving
- **Light & dark mode** — auto-detects your system preference, toggleable in the header

## How to use it

1. Click **Start camera** and allow webcam access
2. Follow the on-screen grip instructions to show each of the 6 faces to the camera
3. Watch the 9 live dots — they show exactly what colour is being read per tile
4. Click **Capture face** for each face, then **Solve it**
5. Press **Next** to step through each move on the 3D cube
6. Keep the real cube in one grip the whole time: **white center up, green center facing you**

## Run it

1. Install the **Live Server** extension in VS Code (`Ctrl+Shift+X` → search "Live Server" by Ritwick Dey → Install)
2. Right-click `index.html` in the file explorer → **Open with Live Server**
3. The app opens at `http://127.0.0.1:5500` in your browser

> **Don't open `index.html` by double-clicking it** — browsers block camera access on `file://` URLs so the webcam won't work. It must go through Live Server.

## Project structure
cubepilot/
├── index.html          page structure (scan / review / solve steps)
├── css/
│   └── styles.css      all styling, light + dark themes
└── js/
├── app.js          camera scanning, colour detection, review UI,
│                   solver, animated Three.js 3D cube
└── vendor/
├── cube.js     cubejs — cube model (MIT)
└── solve.js    cubejs — Kociemba two-phase solver (MIT)
|Three.js is loaded from CDN. Everything else runs locally.

## Where things live in `app.js`

| Function | What it does |
|---|---|
| `PLAN` | 6-face scan order and hand-grip instructions |
| `sampleCell()` | Black-plastic-rejecting colour sampler (9 points per tile, ignores dark pixels) |
| `classify()` | Matches every sticker to the nearest center colour |
| `renderNet()` | Draws the flat cube net for the review/edit screen |
| `$('btnSolve').onclick` | Validates the state and runs the solver |
| `buildFaceletDefs()` | Maps the 54 sticker positions onto the 3D cubies |
| `applyState()` | Colours the 3D cube from the current cube state string |
| `animateMove()` | Animates a single layer turn on the 3D cube |

## Tech

- **Colour detection** — chromaticity-based matching, lighting-robust
- **Solver** — [cubejs](https://github.com/ldez/cubejs) (MIT) — Kociemba two-phase algorithm
- **3D cube** — [Three.js](https://threejs.org/) r128, rendered on a `<canvas>`, drag to rotate
- **No backend** — 100% client-side, camera feed never leaves the browser
