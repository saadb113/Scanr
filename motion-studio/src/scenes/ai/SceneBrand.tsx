import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, AI_COPY } from "../../theme-trading";
import { GridBackground } from "../../components/GridBackground";
import { Glow } from "../../components/Glow";
import { AiWordmark, ChipRow } from "../../components/ai/AiWordmark";
import { KineticHeadline } from "../../components/ai/KineticHeadline";
import { AiCaption } from "../../components/ai/AiCaption";

/**
 * Scene 5 — Brand reveal (25-30s).
 * Clean dark screen, the Scanr wordmark with an electric-blue glow, the
 * final question headline, three beat chips (experiment / no promises /
 * let's build it), and a developer tag. Smooth, quiet, professional close.
 */
export const SceneBrand: React.FC = () => {
  const frame = useCurrentFrame();

  const glowPulse = (Math.sin(frame / 12) + 1) / 2;
  const settleIn = interpolate(frame, [0, 40], [0.985, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const disclaimerIn = interpolate(frame, [96, 116], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ background: AI_COLORS.canvas }}>
      <GridBackground opacity={0.5} />
      <Glow x="50%" y="34%" size={1250} color={AI_COLORS.accentGlow} opacity={0.22 + glowPulse * 0.1} />

      <AbsoluteFill style={{ transform: `scale(${settleIn})` }}>
        {/* Wordmark */}
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "flex-start",
            paddingTop: 520,
          }}
        >
          <AiWordmark product={AI_COPY.product} devBrand={AI_COPY.devBrand} revealStartFrame={8} fontSize={128} />
        </AbsoluteFill>

        {/* Final question */}
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "flex-start",
            paddingTop: 1000,
          }}
        >
          <KineticHeadline
            text={AI_COPY.finalHeadline}
            revealStartFrame={34}
            staggerFrames={5}
            accentWords={["AI"]}
            fontSize={72}
            maxWidth={940}
            glow
          />
        </AbsoluteFill>

        {/* Beat chips */}
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "flex-start",
            paddingTop: 1350,
          }}
        >
          <ChipRow
            chips={[
              { label: "AN EXPERIMENT" },
              { label: "NO PROMISES" },
              { label: AI_COPY.letsBuild, filled: true },
            ]}
            startFrame={62}
            stagger={11}
          />
        </AbsoluteFill>
      </AbsoluteFill>

      {/* Footer */}
      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: 74,
          opacity: disclaimerIn,
        }}
      >
        <AiCaption
          text={AI_COPY.finalDisclaimer}
          variant="tag"
          revealStartFrame={96}
          maxWidth={820}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
