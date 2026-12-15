/**
 * Self-hosted fonts.
 * ------------------
 * We load Space Grotesk, Inter and JetBrains Mono from local .woff2 files in
 * `public/fonts/` (via `staticFile`) instead of `@remotion/google-fonts`, so
 * the render never depends on a live network call to Google's font CDN —
 * only local assets are read at render time.
 *
 * `@remotion/fonts`'s `loadFont` registers a `delayRender` handle and calls
 * `continueRender` once the font file has actually loaded, so Remotion will
 * not start rasterizing frames before the fonts are ready. Importing this
 * module once (done in `src/Root.tsx`) is enough — no need to await anything
 * here.
 *
 * To swap a typeface: drop new .woff2 files into `public/fonts/` and point
 * the `url` fields below at them. To add a weight: add another `loadFont`
 * call with the new weight's file.
 */
import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";

export const FONT_DISPLAY = "Space Grotesk";
export const FONT_UI = "Inter";
export const FONT_MONO = "JetBrains Mono";

const weight = (
  family: string,
  weightValue: string,
  file: string,
): ReturnType<typeof loadFont> =>
  loadFont({
    family,
    weight: weightValue,
    style: "normal",
    url: staticFile(`fonts/${file}`),
  });

void Promise.all([
  weight(FONT_DISPLAY, "500", "SpaceGrotesk-500.woff2"),
  weight(FONT_DISPLAY, "600", "SpaceGrotesk-600.woff2"),
  weight(FONT_DISPLAY, "700", "SpaceGrotesk-700.woff2"),
  weight(FONT_UI, "400", "Inter-400.woff2"),
  weight(FONT_UI, "500", "Inter-500.woff2"),
  weight(FONT_UI, "600", "Inter-600.woff2"),
  weight(FONT_MONO, "400", "JetBrainsMono-400.woff2"),
  weight(FONT_MONO, "500", "JetBrainsMono-500.woff2"),
  weight(FONT_MONO, "700", "JetBrainsMono-700.woff2"),
]);
