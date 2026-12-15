import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { COLORS, COPY, SPACING } from "../theme";
import { GridBackground } from "../components/GridBackground";
import { Glow } from "../components/Glow";
import { LogoReveal } from "../components/LogoReveal";
import { Caption } from "../components/Caption";

/**
 * Scene 4 — Brand reveal (17–25s)
 * Clean brand screen: Scanr wordmark + developer-brand tag, then the final
 * caption/CTA. This is the scene to extend with a voiceover/subtitle track
 * for a future version (see README → "Future versions").
 */
export const Scene4BrandReveal: React.FC = () => {
  const frame = useCurrentFrame();

  const glowOpacity = interpolate(frame, [0, 40], [0, 0.3], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ background: COLORS.canvas }}>
      <GridBackground opacity={0.5} />
      <Glow x="50%" y="36%" size={1000} color={COLORS.accentGlow} opacity={glowOpacity} />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          paddingBottom: 220,
        }}
      >
        <LogoReveal
          product={COPY.product}
          devBrand={COPY.devBrand}
          revealStartFrame={10}
        />
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: SPACING.xxl + 40,
        }}
      >
        <Caption
          text={COPY.finalCaption}
          variant="body"
          revealStartFrame={70}
          maxWidth={760}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
