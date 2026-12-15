import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { COLORS, FONTS, RADIUS, SPACING } from "../theme";

/**
 * StatCard
 * =========
 * A small label/value tile with a colored accent bar and a fade + slide-up
 * entrance. If `value` is a number, it counts up deterministically from 0.
 * Used for individual trade-setup fields (Entry, Stop-loss, Take-profit)
 * and standalone metrics.
 */
export const StatCard: React.FC<{
  label: string;
  value: string | number;
  revealStartFrame?: number;
  accentColor?: string;
  valuePrefix?: string;
  decimals?: number;
}> = ({
  label,
  value,
  revealStartFrame = 0,
  accentColor = COLORS.accent,
  valuePrefix = "",
  decimals = 0,
}) => {
  const frame = useCurrentFrame();

  const entrance = interpolate(
    frame,
    [revealStartFrame, revealStartFrame + 16],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const translateY = interpolate(entrance, [0, 1], [24, 0]);

  const displayValue =
    typeof value === "number"
      ? interpolate(
          frame,
          [revealStartFrame + 4, revealStartFrame + 26],
          [0, value],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        ).toFixed(decimals)
      : value;

  return (
    <div
      style={{
        opacity: entrance,
        transform: `translateY(${translateY}px)`,
        background: COLORS.elevated,
        border: `1px solid ${COLORS.border}`,
        borderRadius: RADIUS.md,
        padding: `${SPACING.sm}px ${SPACING.md}px`,
        display: "flex",
        flexDirection: "column",
        gap: 6,
        position: "relative",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: 4,
          background: accentColor,
        }}
      />
      <span
        style={{
          fontFamily: FONTS.ui,
          fontSize: 16,
          fontWeight: 600,
          color: COLORS.textTertiary,
          textTransform: "uppercase",
          letterSpacing: 0.5,
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontFamily: FONTS.mono,
          fontSize: 32,
          fontWeight: 500,
          color: COLORS.textPrimary,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {valuePrefix}
        {displayValue}
      </span>
    </div>
  );
};
