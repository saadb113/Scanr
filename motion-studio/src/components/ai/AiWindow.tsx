import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS } from "../../theme-trading";

/**
 * AiWindow
 * =========
 * Terminal/browser chrome for this video's UI shots: traffic-light dots,
 * mono title, and an optional status pill with a pulsing dot (used for the
 * "MARKET SCANNING" and live states). Blue palette variant of the shared
 * `TerminalWindow`.
 */
export const AiWindow: React.FC<{
  title: string;
  width: number;
  height?: number;
  pillText?: string;
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ title, width, height, pillText, children, style }) => {
  const frame = useCurrentFrame();
  const pulse = (Math.sin(frame / 8) + 1) / 2; // 0..1

  return (
    <div
      style={{
        width,
        height,
        background: AI_COLORS.surface,
        border: `1px solid ${AI_COLORS.border}`,
        borderRadius: RADIUS.lg,
        boxShadow: "0 24px 70px rgba(0,0,0,0.6)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        ...style,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "18px 24px",
          borderBottom: `1px solid ${AI_COLORS.border}`,
          background: AI_COLORS.elevated,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", gap: 8 }}>
          <Dot />
          <Dot />
          <Dot />
        </div>
        <div
          style={{
            fontFamily: FONTS.mono,
            fontSize: 19,
            color: AI_COLORS.textSecondary,
            letterSpacing: 0.3,
            marginLeft: 6,
          }}
        >
          {title}
        </div>
        {pillText ? (
          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: 7,
              padding: "4px 13px",
              borderRadius: RADIUS.full,
              background: AI_COLORS.accentSoft,
              border: `1px solid ${AI_COLORS.accentBorder}`,
              opacity: interpolate(frame, [6, 20], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              }),
            }}
          >
            <div
              style={{
                width: 7,
                height: 7,
                borderRadius: RADIUS.full,
                background: AI_COLORS.accent,
                boxShadow: `0 0 ${6 + pulse * 8}px ${AI_COLORS.accentGlow}`,
              }}
            />
            <span
              style={{
                fontFamily: FONTS.ui,
                fontSize: 15,
                fontWeight: 700,
                letterSpacing: 0.8,
                color: AI_COLORS.accentBright,
              }}
            >
              {pillText}
            </span>
          </div>
        ) : null}
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>{children}</div>
    </div>
  );
};

const Dot: React.FC = () => (
  <div
    style={{
      width: 11,
      height: 11,
      borderRadius: RADIUS.full,
      background: "rgba(255,255,255,0.18)",
    }}
  />
);
