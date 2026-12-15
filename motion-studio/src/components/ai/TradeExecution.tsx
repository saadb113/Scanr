import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS, SPACING } from "../../theme-trading";
import { ORDER_AI } from "../../data/tradingData";
import { formatClock } from "./helpers";

/**
 * TradeExecution
 * ================
 * The execution band: a big "PLACE ORDER" button that slides in, gets
 * pressed (scale dip + flash) and turns into a filled-order confirmation;
 * an order row slots in underneath with a pulsing OPEN status and a running
 * session clock. Deliberately reads as a simulated execution — the scene
 * adds its own disclaimer.
 */
export const TradeExecution: React.FC<{
  revealStartFrame?: number;
  pressAtFrame?: number;
  width: number;
}> = ({ revealStartFrame = 0, pressAtFrame = 40, width }) => {
  const frame = useCurrentFrame();

  const entrance = interpolate(frame, [revealStartFrame, revealStartFrame + 16], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const slideUp = interpolate(entrance, [0, 1], [36, 0]);

  const pressed = frame >= pressAtFrame;
  const pressScale = pressed
    ? 1 -
      Math.abs(Math.sin((frame - pressAtFrame) / 3)) *
        0.07 *
        Math.max(0, 1 - (frame - pressAtFrame) / 14)
    : 1;
  const flash = interpolate(frame, [pressAtFrame, pressAtFrame + 12], [0.5, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const orderRowIn = interpolate(frame, [pressAtFrame + 14, pressAtFrame + 32], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const glowPulse = (Math.sin((frame - pressAtFrame) / 9) + 1) / 2;

  if (!pressed) {
    return (
      <div
        style={{
          width,
          opacity: entrance,
          transform: `translateY(${slideUp}px)`,
        }}
      >
        <div
          style={{
            height: 96,
            borderRadius: RADIUS.md,
            background: AI_COLORS.accent,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 14,
            boxShadow: `0 12px 44px ${AI_COLORS.accentGlow}`,
          }}
        >
          <span
            style={{
              fontFamily: FONTS.ui,
              fontSize: 30,
              fontWeight: 800,
              letterSpacing: 2,
              color: AI_COLORS.canvas,
            }}
          >
            PLACE ORDER
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        width,
        opacity: entrance,
        transform: `translateY(${slideUp}px)`,
        display: "flex",
        flexDirection: "column",
        gap: SPACING.sm,
      }}
    >
      {/* Filled button → confirm state */}
      <div
        style={{
          height: 96,
          borderRadius: RADIUS.md,
          background: AI_COLORS.accentSoft,
          border: `1px solid ${AI_COLORS.accentBorder}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          transform: `scale(${pressScale})`,
          boxShadow: `0 0 ${20 + glowPulse * 26}px ${AI_COLORS.accentGlow}`,
          position: "relative",
          overflow: "hidden",
        }}
      >
        <div style={{ position: "absolute", inset: 0, background: "#ffffff", opacity: flash, pointerEvents: "none" }} />
        <span style={{ fontSize: 34, color: AI_COLORS.accent, fontWeight: 700 }}>&#10003;</span>
        <span
          style={{
            fontFamily: FONTS.ui,
            fontSize: 28,
            fontWeight: 800,
            letterSpacing: 2,
            color: AI_COLORS.accentBright,
          }}
        >
          ORDER PLACED
        </span>
      </div>

      {/* Order row */}
      <div
        style={{
          opacity: orderRowIn,
          transform: `translateY(${(1 - orderRowIn) * 20}px)`,
          background: AI_COLORS.surface,
          border: `1px solid ${AI_COLORS.border}`,
          borderRadius: RADIUS.md,
          padding: `${SPACING.sm}px ${SPACING.md}px`,
          display: "flex",
          alignItems: "center",
          gap: SPACING.sm,
        }}
      >
        <div
          style={{
            width: 9,
            height: 9,
            borderRadius: RADIUS.full,
            background: AI_COLORS.accent,
            boxShadow: `0 0 ${6 + glowPulse * 8}px ${AI_COLORS.accentGlow}`,
            flexShrink: 0,
          }}
        />
        <span
          style={{
            fontFamily: FONTS.mono,
            fontSize: 21,
            fontWeight: 500,
            color: AI_COLORS.textPrimary,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {ORDER_AI.pair} · {ORDER_AI.side} · {ORDER_AI.price}
        </span>
        <span
          style={{
            marginLeft: "auto",
            fontFamily: FONTS.ui,
            fontSize: 15,
            fontWeight: 800,
            letterSpacing: 1,
            color: AI_COLORS.accentBright,
            background: AI_COLORS.accentSoft,
            border: `1px solid ${AI_COLORS.accentBorder}`,
            borderRadius: RADIUS.full,
            padding: "4px 14px",
          }}
        >
          OPEN
        </span>
        <span
          style={{
            fontFamily: FONTS.mono,
            fontSize: 17,
            color: AI_COLORS.textTertiary,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {formatClock(frame / 30)}
        </span>
      </div>

      <div
        style={{
          marginTop: 2,
          fontFamily: FONTS.ui,
          fontSize: 15,
          color: AI_COLORS.textTertiary,
          textAlign: "center",
          letterSpacing: 0.3,
        }}
      >
        Simulated execution · development experiment — not financial advice
      </div>
    </div>
  );
};
