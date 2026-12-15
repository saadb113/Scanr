import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { AI_COLORS, FONTS, RADIUS, SPACING } from "../../theme-trading";

/**
 * AiWordmark
 * ===========
 * End-scene brand lockup: the Scanr wordmark scales in with an
 * electric-blue underline sweep and the saadbuilds tag underneath. The
 * underline carries a soft glow that breathes once settled.
 */
export const AiWordmark: React.FC<{
  product?: string;
  devBrand?: string;
  revealStartFrame?: number;
  fontSize?: number;
}> = ({ product = "Scanr", devBrand = "saadbuilds", revealStartFrame = 0, fontSize = 132 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const t = spring({
    frame: frame - revealStartFrame,
    fps,
    config: { damping: 200, mass: 0.6, stiffness: 120 },
  });

  const opacity = interpolate(frame, [revealStartFrame, revealStartFrame + 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const underline = interpolate(
    frame,
    [revealStartFrame + 16, revealStartFrame + 42],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const tagIn = interpolate(frame, [revealStartFrame + 44, revealStartFrame + 62], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const glowPulse = (Math.sin(frame / 14) + 1) / 2;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: SPACING.sm,
        opacity,
        transform: `scale(${0.86 + t * 0.14})`,
      }}
    >
      <div
        style={{
          fontFamily: FONTS.display,
          fontWeight: 700,
          fontSize,
          color: AI_COLORS.textPrimary,
          letterSpacing: 1,
          textShadow: `0 0 ${26 + glowPulse * 34}px ${AI_COLORS.accentGlow}`,
        }}
      >
        {product}
      </div>
      <div
        style={{
          width: 236,
          height: 4,
          background: AI_COLORS.accent,
          borderRadius: 999,
          transformOrigin: "center",
          transform: `scaleX(${underline})`,
          boxShadow: `0 0 ${14 + glowPulse * 16}px ${AI_COLORS.accentGlow}`,
        }}
      />
      {devBrand ? (
        <div
          style={{
            fontFamily: FONTS.mono,
            fontWeight: 400,
            fontSize: 23,
            color: AI_COLORS.textTertiary,
            opacity: tagIn,
            letterSpacing: 0.4,
          }}
        >
          by {devBrand}
        </div>
      ) : null}
    </div>
  );
};

/**
 * ChipRow — small pill chips revealed one by one; used for the ending beats
 * ("AN EXPERIMENT" / "NO PROMISES" / "LET'S BUILD IT.").
 */
export const ChipRow: React.FC<{
  chips: { label: string; filled?: boolean }[];
  startFrame?: number;
  stagger?: number;
}> = ({ chips, startFrame = 60, stagger = 12 }) => {
  const frame = useCurrentFrame();
  return (
    <div style={{ display: "flex", gap: SPACING.sm, justifyContent: "center", flexWrap: "wrap" }}>
      {chips.map((chip, i) => {
        const at = startFrame + i * stagger;
        const t = addChipOpacity(frame, at);
        return (
          <div
            key={chip.label}
            style={{
              opacity: t,
              transform: `translateY(${(1 - t) * 26}px)`,
              fontFamily: FONTS.ui,
              fontSize: 19,
              fontWeight: 800,
              letterSpacing: 1.4,
              padding: "12px 26px",
              borderRadius: RADIUS.full,
              marginRight: -4,
              background: chip.filled ? AI_COLORS.accent : AI_COLORS.surface,
              border: `1px solid ${chip.filled ? AI_COLORS.accent : AI_COLORS.border}`,
              color: chip.filled ? AI_COLORS.canvas : AI_COLORS.textSecondary,
              boxShadow: chip.filled ? `0 0 30px ${AI_COLORS.accentGlow}` : undefined,
              whiteSpace: "nowrap",
            }}
          >
            {chip.label}
          </div>
        );
      })}
    </div>
  );
};

const addChipOpacity = (frame: number, at: number): number =>
  interpolate(frame, [at, at + 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
