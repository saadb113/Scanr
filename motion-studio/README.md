# Scanr Motion Studio

A standalone Remotion (React + TypeScript) project for producing short,
vertical (1080×1920, 30fps) motion-graphics videos for **Scanr** and its
developer brand, **saadbuilds**. It is independent of `frontend/` and
`backend/` — its own `package.json`, its own `node_modules`, nothing shared.

The goal is to make *future* videos easy to produce by editing content
(text, mock data, timing, optional screen recordings) rather than rewriting
animation code. Everything scene-specific lives in `src/theme.ts` and
`src/data/mockData.ts`; the components in `src/components/` and scenes in
`src/scenes/` just read from those two files.

## What's in here

```
motion-studio/
  src/
    theme.ts                 # colors, fonts, spacing, radii, scene durations, copy
    fonts.ts                 # self-hosted font loading (see "Fonts" below)
    data/mockData.ts         # illustrative scanner rows, candles, trade setup
    components/              # the 8 reusable building blocks + 2 background helpers
      TerminalWindow.tsx
      ScannerTable.tsx
      CandlestickChart.tsx
      StatCard.tsx
      TradeSetupCard.tsx
      HighlightRing.tsx
      Caption.tsx
      LogoReveal.tsx
      GridBackground.tsx     # grid-texture backdrop (helper, used by every scene)
      Glow.tsx                # soft ambient glow blob (helper)
      ScreenRecording.tsx     # optional local screen-recording wrapper (see below)
    scenes/
      Scene1Hook.tsx          # 0–3s   "Finding a good crypto setup…" headline
      Scene2Scanner.tsx       # 3–9s   scanner table animates in, one row highlighted
      Scene3Analysis.tsx      # 9–17s  camera zoom into the trade-setup card
      Scene4BrandReveal.tsx   # 17–25s Scanr wordmark + final caption/CTA
    compositions/
      ScanrPromo.tsx          # assembles the 4 scenes with cross-fade transitions
    Root.tsx                  # registers the `ScanrPromo` composition
    index.ts                  # Remotion entry point
  public/
    fonts/                    # self-hosted Space Grotesk / Inter / JetBrains Mono .woff2 files
    recordings/               # (empty) drop optional screen-capture clips here
  out/
    ScanrPromo.mp4            # rendered output (gitignored by convention — see below)
```

## Prerequisites

- Node.js (this machine has v24; the scaffold also supports Node 20/22 — see
  `package.json` → `engines`).
- Windows, macOS or Linux. No system `ffmpeg` is required — Remotion's
  renderer (`@remotion/cli` / `@remotion/renderer`) bundles its own Chromium
  ("headless shell") and compositing pipeline.

Install dependencies once:

```bash
cd motion-studio
npm install
```

On first use of any Remotion CLI command (`npm run dev`, `npx remotion
render`, etc.), Remotion downloads a Chromium "headless shell" build to a
local cache (not checked into the repo). That's a one-time download, not a
render-time dependency on a live API — after it's cached, rendering is fully
offline.

## Preview workflow

```bash
npm run dev
```

This opens Remotion Studio (a local dev server) with a scrubbable timeline
for the `ScanrPromo` composition — use it to step through all four scenes
and the cross-fades between them frame by frame.

## Rendering the final MP4

Exact command used to produce `out/ScanrPromo.mp4`:

```bash
npx remotion render src/index.ts ScanrPromo out/ScanrPromo.mp4 --codec=h264
```

- `ScanrPromo` is the composition ID (registered in `src/Root.tsx`).
- `--codec=h264` produces a standard H.264 MP4 (Remotion's default codec for
  `.mp4` output already resolves to H.264, so this is a safety-net flag more
  than a necessity — it's explicit here so the command is unambiguous to
  copy-paste).
- Output is 1080×1920 @ 30fps, ~25 seconds (750 frames), matching
  `TOTAL_DURATION_IN_FRAMES` / `VIDEO` in `src/theme.ts`.

## Editing for a new video

Everything you're likely to want to change for a *new* video lives in two
files:

### `src/theme.ts`

- **Colors / fonts / spacing / radii** — restyle the whole video from one
  place. The palette matches Scanr's real product design system
  (`design-v2/css/tokens.css`, `design-v2/DESIGN_SYSTEM.md` at the repo
  root): near-black/charcoal backgrounds, accent green around `#18cf93`,
  Space Grotesk / Inter / JetBrains Mono.
- **`SCENE_DURATION`** — each scene's length in frames (30fps). Change a
  number here to make a scene longer or shorter; nothing else needs to
  change. `TRANSITION_FRAMES` controls how long the cross-fade between
  scenes lasts.
- **`COPY`** — every piece of on-screen text (headline, captions, CTA,
  product/dev-brand names) in one place.

### `src/data/mockData.ts`

- **`SCANNER_ROWS`** — the coin rows shown in Scene 2. Set `highlighted:
  true` on the row that should get called out as "the candidate".
- **`CANDLES`** — the illustrative price path drawn behind the setup card in
  Scene 3. Hand-authored on purpose (no `Math.random`) so every render is
  frame-identical — replace the array with different OHLC values, keep the
  same shape.
- **`TRADE_SETUP`** — the direction/entry/stop-loss/take-profit/score shown
  in Scene 3's `TradeSetupCard`.

All mock data is explicitly illustrative — `TradeSetupCard` always renders
an "Illustrative example only — not financial advice" line, and Scene 2/3
captions label the data as illustrative too. Keep that labeling if you swap
in new mock numbers; don't present mock data as real performance.

### Replacing the logo / brand name

`src/components/LogoReveal.tsx` renders `COPY.product` / `COPY.devBrand` as
styled text (Space Grotesk + an accent underline sweep), not an image, so
there's no logo file to replace by default. To use a real logo image
instead: drop the file in `public/` (e.g. `public/logo.svg`) and render it
with `<Img src={staticFile("logo.svg")} />` (from `remotion`) inside
`LogoReveal.tsx` in place of the text, keeping the same entrance timing.

### Adding a real screen recording

`src/components/ScreenRecording.tsx` wraps Remotion's `OffthreadVideo` and
renders nothing if no `src` is given, so the default `ScanrPromo` build
never depends on a recording existing. To use one:

1. Put the clip in `public/recordings/` (e.g. `public/recordings/scanner-demo.mp4`).
2. In the relevant scene (e.g. `Scene2Scanner.tsx`), render it inside (or
   instead of) the `TerminalWindow`:

   ```tsx
   <ScreenRecording src="recordings/scanner-demo.mp4" width={windowWidth} height={640} />
   ```

3. Local video assets only — no remote URLs — keeps rendering deterministic
   and offline, per the project's constraints.

## Future versions: voiceover + subtitles

- **Voiceover**: add a local audio file to `public/` and render it with
  Remotion's `<Audio src={staticFile("voiceover.mp3")} />` inside
  `ScanrPromo.tsx` (or per-scene, if you want the track to start partway
  through). Keep the file local for the same offline-rendering reason as
  video.
- **Subtitles**: `Caption` already fades/slides text in and out on explicit
  frame numbers (`revealStartFrame` / `exitAtFrame`), which is the same
  primitive a subtitle track needs — add more, shorter `Caption` instances
  timed to the voiceover instead of (or alongside) the current scene
  captions.

## Quality control already performed

- `npx tsc --noEmit` — no type errors.
- `npx eslint src` — no lint errors/warnings.
- Composition registered and inspected in Remotion Studio: all 4 scenes,
  transitions, text, counters and chart draw-ins checked frame by frame.
- Rendered the real MP4 (`out/ScanrPromo.mp4`) with the command above and
  verified duration, resolution, codec and that the render log reported zero
  failed frames / missing-font warnings.

## Windows-specific notes

- No system `ffmpeg`/`ffprobe` install is required. Remotion's own
  `@remotion/renderer` bundles everything needed to encode H.264 MP4 and to
  render arbitrary frames as stills for inspection
  (`npx remotion still src/index.ts ScanrPromo out/frame.png --frame=<n>`),
  which is how individual frames were spot-checked on this machine instead
  of extracting frames with `ffmpeg`.
- This project was scaffolded and rendered from PowerShell / Git Bash on
  Windows 11 with Node 24. `npm run dev` / `npx remotion render` worked
  without extra setup once dependencies were installed — see the final
  report for this project for anything that needed a workaround on this
  machine.
- Fonts are self-hosted `.woff2` files under `public/fonts/` (loaded via
  `@remotion/fonts`'s `loadFont`, see `src/fonts.ts`) rather than
  `@remotion/google-fonts`, specifically so rendering never makes a live
  network call to Google's font CDN — only local files, which also avoids
  any first-render flakiness from DNS/network issues on a locked-down
  Windows machine.
