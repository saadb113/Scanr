import React from "react";
import { OffthreadVideo, staticFile } from "remotion";
import { RADIUS } from "../theme";

/**
 * ScreenRecording
 * =================
 * Drop a local screen-capture clip into `public/recordings/<file>` and
 * render it inside a TerminalWindow (or anywhere) via:
 *
 *   <ScreenRecording src="recordings/scanner-demo.mp4" />
 *
 * Nothing renders (and nothing throws) if `src` is omitted, so the default
 * ScanrPromo composition never depends on a recording existing — see
 * `README.md` → "Adding a real screen recording" for how scenes opt in.
 */
export const ScreenRecording: React.FC<{
  src?: string;
  width?: number;
  height?: number;
  startFromSeconds?: number;
  muted?: boolean;
}> = ({ src, width, height, startFromSeconds = 0, muted = true }) => {
  if (!src) return null;

  return (
    <OffthreadVideo
      src={staticFile(src)}
      muted={muted}
      trimBefore={Math.round(startFromSeconds * 30)}
      style={{
        width,
        height,
        objectFit: "cover",
        borderRadius: RADIUS.md,
        display: "block",
      }}
    />
  );
};
