import React from "react";
import { interpolate, useCurrentFrame } from "remotion";

/**
 * Sparkline
 * ==========
 * Tiny static polyline (reveal wipes left→right) used inside scanner rows.
 */
export const Sparkline: React.FC<{
  points: number[];
  width: number;
  height: number;
  revealStartFrame?: number;
  color: string;
}> = ({ points, width, height, revealStartFrame = 0, color }) => {
  const frame = useCurrentFrame();

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const stepX = width / (points.length - 1);

  const d = points
    .map((p, i) => {
      const x = i * stepX;
      const y = height - ((p - min) / span) * (height - 4) - 2;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");

  const progress = interpolate(frame, [revealStartFrame, revealStartFrame + 22], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <div
      style={{
        width,
        height,
        clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)`,
      }}
    >
      <svg width={width} height={height}>
        <path d={d} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" />
      </svg>
    </div>
  );
};
