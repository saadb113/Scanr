import React from "react";
import { COLORS } from "../theme";

/**
 * HighlightRing
 * ==============
 * A pure presentational progress ring. It renders whatever `progress` (0–1)
 * it is given — callers compute `progress` deterministically from the
 * current frame (e.g. with `interpolate`), which keeps this component
 * reusable both as:
 *   - a circular "risk / setup score" meter (TradeSetupCard), and
 *   - a rectangular outline that sweeps around an arbitrary element to call
 *     it out (the highlighted row in ScannerTable).
 *
 * Pass `shape="rect"` with `width`/`height` to outline a rectangular area
 * instead of drawing a circle.
 */
export const HighlightRing: React.FC<{
  progress: number; // 0–1
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
  glow?: boolean;
  shape?: "circle" | "rect";
  width?: number;
  height?: number;
  radius?: number;
}> = ({
  progress,
  size = 160,
  strokeWidth = 10,
  color = COLORS.accent,
  trackColor = COLORS.borderSubtle,
  glow = true,
  shape = "circle",
  width,
  height,
  radius = 20,
}) => {
  const clamped = Math.max(0, Math.min(1, progress));

  if (shape === "rect") {
    const w = width ?? size;
    const h = height ?? size;
    const perimeter = 2 * (w + h) - 8 * radius + 2 * Math.PI * radius;
    const dashOffset = perimeter * (1 - clamped);

    return (
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{
          position: "absolute",
          inset: 0,
          overflow: "visible",
          filter: glow ? `drop-shadow(0 0 14px ${COLORS.accentGlow})` : undefined,
        }}
      >
        <rect
          x={strokeWidth / 2}
          y={strokeWidth / 2}
          width={w - strokeWidth}
          height={h - strokeWidth}
          rx={radius}
          ry={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
        />
        <rect
          x={strokeWidth / 2}
          y={strokeWidth / 2}
          width={w - strokeWidth}
          height={h - strokeWidth}
          rx={radius}
          ry={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={perimeter}
          strokeDashoffset={dashOffset}
        />
      </svg>
    );
  }

  const r = size / 2 - strokeWidth;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - clamped);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      style={{
        filter: glow ? `drop-shadow(0 0 14px ${COLORS.accentGlow})` : undefined,
      }}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={trackColor}
        strokeWidth={strokeWidth}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
};
