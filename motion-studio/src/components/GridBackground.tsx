import React from "react";
import { AbsoluteFill } from "remotion";
import { COLORS } from "../theme";

/**
 * Subtle fixed grid texture, matching Scanr's real `.bg-texture` treatment
 * (`design-v2/css/tokens.css`) — a faint line grid masked so it fades out
 * toward the edges instead of reading as noise across the whole frame.
 */
export const GridBackground: React.FC<{
  opacity?: number;
  cell?: number;
}> = ({ opacity = 0.6, cell = 64 }) => {
  return (
    <AbsoluteFill
      style={{
        opacity,
        backgroundImage: `linear-gradient(${COLORS.borderSubtle} 1px, transparent 1px), linear-gradient(90deg, ${COLORS.borderSubtle} 1px, transparent 1px)`,
        backgroundSize: `${cell}px ${cell}px`,
        maskImage:
          "radial-gradient(ellipse 85% 55% at 50% 30%, black 0%, transparent 72%)",
        WebkitMaskImage:
          "radial-gradient(ellipse 85% 55% at 50% 30%, black 0%, transparent 72%)",
      }}
    />
  );
};
