import React from "react";
import { COLORS, FONTS, RADIUS, SHADOW, SPACING } from "../theme";

/**
 * TerminalWindow
 * ===============
 * A browser/terminal-chrome frame (traffic-light dots, title bar, optional
 * "Live" pill) that wraps any content — ScannerTable, CandlestickChart, a
 * future screen-recording clip, etc. Mirrors the "browser-chrome-framed"
 * mock treatment Scanr's real marketing pages use for product shots
 * (`design-v2/DESIGN_SYSTEM.md`, `.hero-visual`).
 */
export const TerminalWindow: React.FC<{
  title: string;
  width: number;
  height?: number;
  live?: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ title, width, height, live = false, children, style }) => {
  return (
    <div
      style={{
        width,
        height,
        background: COLORS.surface,
        border: `1px solid ${COLORS.border}`,
        borderRadius: RADIUS.lg,
        boxShadow: SHADOW.lg,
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
          gap: SPACING.sm,
          padding: `${SPACING.sm}px ${SPACING.md}px`,
          borderBottom: `1px solid ${COLORS.border}`,
          background: COLORS.elevated,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", gap: 8 }}>
          <Dot color="rgba(255,255,255,0.18)" />
          <Dot color="rgba(255,255,255,0.18)" />
          <Dot color="rgba(255,255,255,0.18)" />
        </div>
        <div
          style={{
            fontFamily: FONTS.mono,
            fontSize: 20,
            color: COLORS.textSecondary,
            letterSpacing: 0.2,
            marginLeft: SPACING.xs,
          }}
        >
          {title}
        </div>
        {live ? (
          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "4px 12px",
              borderRadius: RADIUS.full,
              background: COLORS.accentSoft,
              border: `1px solid ${COLORS.accentBorder}`,
            }}
          >
            <div
              style={{
                width: 6,
                height: 6,
                borderRadius: RADIUS.full,
                background: COLORS.accent,
                boxShadow: `0 0 8px ${COLORS.accentGlow}`,
              }}
            />
            <span
              style={{
                fontFamily: FONTS.ui,
                fontSize: 16,
                fontWeight: 600,
                color: COLORS.accent,
              }}
            >
              Live
            </span>
          </div>
        ) : null}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>{children}</div>
    </div>
  );
};

const Dot: React.FC<{ color: string }> = ({ color }) => (
  <div
    style={{
      width: 11,
      height: 11,
      borderRadius: RADIUS.full,
      background: color,
    }}
  />
);
