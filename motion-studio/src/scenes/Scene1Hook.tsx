import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { COLORS, COPY, FONTS, SPACING } from "../theme";
import { GridBackground } from "../components/GridBackground";
import { Glow } from "../components/Glow";
import { Caption } from "../components/Caption";

/**
 * Scene 1 — Hook (0–3s)
 * A dark grid background with a slow camera-style zoom, then the headline.
 * Edit the hook line in `theme.ts` → `COPY.hook`.
 */
export const Scene1Hook: React.FC = () => {
  const frame = useCurrentFrame();

  // Slow, subtle zoom-out — gives the static background a sense of motion
  // without being flashy.
  const zoom = interpolate(frame, [0, 90], [1.08, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const tagOpacity = interpolate(frame, [4, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ background: COLORS.canvas }}>
      <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
        <GridBackground />
        <Glow x="50%" y="38%" size={900} color={COLORS.accentGlow} opacity={0.25} />
      </AbsoluteFill>

      <div
        style={{
          position: "absolute",
          top: SPACING.xxl,
          left: SPACING.xl,
          fontFamily: FONTS.ui,
          fontWeight: 600,
          fontSize: 26,
          letterSpacing: 0.5,
          color: COLORS.textTertiary,
          opacity: tagOpacity,
        }}
      >
        {COPY.product}
      </div>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          padding: `0 ${SPACING.xl}px`,
        }}
      >
        <Caption
          text={COPY.hook}
          variant="headline"
          align="center"
          revealStartFrame={14}
          accentText="100 charts"
          maxWidth={880}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
