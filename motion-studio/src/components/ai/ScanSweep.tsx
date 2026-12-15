import React from "react";
import { useCurrentFrame } from "remotion";
import { AI_COLORS, RADIUS } from "../../theme-trading";

/**
 * ScanSweep
 * ==========
 * A thin luminous line that repeatedly sweeps down a container (absolute
 * positioned inside the caller's relative wrapper). Represents the agent
 * "scanning" the interface under it.
 */
export const ScanSweep: React.FC<{
  width: number;
  height: number;
  startFrame?: number;
  firstPassAt?: number;
  passDuration?: number;
  gateFrame?: number; // pause the sweep until this frame (0 = always)
}> = ({
  width,
  height,
  startFrame = 0,
  passDuration = 95,
  gateFrame = 0,
}) => {
  const frame = useCurrentFrame();

  const active = frame > startFrame + gateFrame;
  const progress = active
    ? (((frame - startFrame - gateFrame) % passDuration) / passDuration)
    : 0;
  const edgeFade =
    Math.min(1, progress * 8) * Math.min(1, (1 - progress) * 8);

  const y = progress * height;

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: y,
        width,
        height: 46,
        opacity: edgeFade,
        pointerEvents: "none",
        background: `linear-gradient(180deg, transparent 0%, ${AI_COLORS.cyanSoft} 58%, rgba(85,230,255,0.3) 78%, rgba(85,230,255,0.8) 99%)`,
        maskImage: `linear-gradient(90deg, transparent 0%, rgba(0,0,0,1) 18px, rgba(0,0,0,1) ${width - 18}px, transparent 100%)`,
        WebkitMaskImage: `linear-gradient(90deg, transparent 0%, rgba(0,0,0,1) 18px, rgba(0,0,0,1) ${width - 18}px, transparent 100%)`,
        borderBottom: "none",
        borderRadius: RADIUS.full,
      }}
    />
  );
};
