import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { COLORS, FONTS } from "../theme";

/**
 * LogoReveal
 * ===========
 * Animated wordmark reveal for the brand scene: "Scanr" scales/fades in with
 * an accent underline that sweeps left-to-right, followed by the
 * `saadbuilds` developer-brand tag fading in underneath. Edit `product` /
 * `devBrand` props (or their defaults, sourced from `theme.ts`) to re-brand.
 */
export const LogoReveal: React.FC<{
  product: string;
  devBrand?: string;
  revealStartFrame?: number;
}> = ({ product, devBrand, revealStartFrame = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const scale = spring({
    frame: frame - revealStartFrame,
    fps,
    config: { damping: 200, mass: 0.6, stiffness: 120 },
  });

  const opacity = interpolate(
    frame,
    [revealStartFrame, revealStartFrame + 18],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  const underline = interpolate(
    frame,
    [revealStartFrame + 16, revealStartFrame + 40],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  const tagOpacity = interpolate(
    frame,
    [revealStartFrame + 46, revealStartFrame + 66],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 20,
        opacity,
        transform: `scale(${0.85 + scale * 0.15})`,
      }}
    >
      <div
        style={{
          fontFamily: FONTS.display,
          fontWeight: 700,
          fontSize: 104,
          color: COLORS.textPrimary,
          letterSpacing: 1,
        }}
      >
        {product}
      </div>
      <div
        style={{
          width: 220,
          height: 4,
          background: COLORS.accent,
          borderRadius: 999,
          transformOrigin: "center",
          transform: `scaleX(${underline})`,
          boxShadow: `0 0 20px ${COLORS.accentGlow}`,
        }}
      />
      {devBrand ? (
        <div
          style={{
            fontFamily: FONTS.ui,
            fontWeight: 500,
            fontSize: 24,
            color: COLORS.textTertiary,
            opacity: tagOpacity,
            letterSpacing: 0.4,
          }}
        >
          by {devBrand}
        </div>
      ) : null}
    </div>
  );
};
