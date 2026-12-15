import React from "react";

/**
 * A soft ambient glow blob. Used sparingly behind headlines/logos/highlighted
 * cards — never as decoration on its own, in line with the brief's "avoid
 * excessive particles, random gradients, flashy effects" direction.
 */
export const Glow: React.FC<{
  x: number | string;
  y: number | string;
  size: number;
  color: string;
  opacity?: number;
}> = ({ x, y, size, color, opacity = 1 }) => {
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: size,
        height: size,
        transform: "translate(-50%, -50%)",
        background: `radial-gradient(circle, ${color} 0%, transparent 70%)`,
        opacity,
        pointerEvents: "none",
      }}
    />
  );
};
