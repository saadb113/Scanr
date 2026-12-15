import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { AI_COLORS, FONTS, RADIUS } from "../../theme-trading";

const SEGMENT = 42;

/**
 * PipelineSteps
 * ==============
 * The agent's job as a horizontal pipeline: ANALYZE → MANAGE RISK →
 * EXECUTE. Each node springs in at its threshold (glow while running),
 * the connecting segment fills toward the next node, and a check mark
 * appears once the node has been active for a stretch.
 * Pure frame inputs — thresholds come from the scene.
 */
export const PipelineSteps: React.FC<{
  steps: string[];
  thresholds: number[];
  width: number;
}> = ({ steps, thresholds, width }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const nodeWidth = (width - SEGMENT * (steps.length - 1)) / steps.length;

  return (
    <div
      style={{
        width,
        display: "flex",
        alignItems: "center",
        gap: SEGMENT,
      }}
    >
      {steps.map((label, i) => {
        const at = thresholds[i];
        const pop = Math.max(
          0,
          Math.min(
            1,
            spring({
              frame: frame - at,
              fps,
              config: { damping: 18, mass: 0.6, stiffness: 150 },
            }),
          ),
        );
        const active = frame >= at;
        const fillProgress = interpolate(frame, [at, at + 24], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const done = frame > at + 24;

        return (
          <React.Fragment key={label}>
            {i > 0 ? <Connect fill={fillProgress} /> : null}
            <div style={{ width: nodeWidth }}>
              <div
                style={{
                  height: 84,
                  borderRadius: RADIUS.md,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: active ? AI_COLORS.accentSoft : AI_COLORS.elevated,
                  border: `1px solid ${active ? AI_COLORS.accentBorder : AI_COLORS.border}`,
                  boxShadow: active && !done ? `0 0 24px ${AI_COLORS.accentGlow}` : undefined,
                  transform: `scale(${0.9 + pop * 0.1})`,
                }}
              >
                <span
                  style={{
                    fontFamily: FONTS.ui,
                    fontSize: 20,
                    fontWeight: 800,
                    letterSpacing: 1.1,
                    color: active ? AI_COLORS.accentBright : AI_COLORS.textTertiary,
                    textTransform: "uppercase",
                    whiteSpace: "nowrap",
                  }}
                >
                  {label}
                  {done ? " \u2713" : ""}
                </span>
              </div>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};

const Connect: React.FC<{ fill: number }> = ({ fill }) => (
  <div
    style={{
      width: SEGMENT,
      height: 3,
      borderRadius: 2,
      background: "rgba(255,255,255,0.1)",
      position: "relative",
      overflow: "hidden",
      flexShrink: 0,
    }}
  >
    <div
      style={{
        position: "absolute",
        inset: 0,
        width: `${fill * 100}%`,
        background: AI_COLORS.accent,
        boxShadow: `0 0 8px ${AI_COLORS.accentGlow}`,
      }}
    />
  </div>
);
