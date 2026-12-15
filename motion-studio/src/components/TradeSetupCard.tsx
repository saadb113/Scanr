import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { COLORS, FONTS, RADIUS, SHADOW, SPACING } from "../theme";
import type { TradeSetup } from "../data/mockData";
import { StatCard } from "./StatCard";
import { HighlightRing } from "./HighlightRing";

/**
 * TradeSetupCard
 * ===============
 * The "analysis" card: symbol + direction badge, entry/stop-loss/take-profit
 * stats (via StatCard, staggered in), and a circular setup-score meter (via
 * HighlightRing) that sweeps in last. Always renders an "illustrative"
 * disclaimer — this card exists specifically to demo mock trade data, so the
 * label must never be skippable.
 */
export const TradeSetupCard: React.FC<{
  setup: TradeSetup;
  width: number;
  revealStartFrame?: number;
}> = ({ setup, width, revealStartFrame = 0 }) => {
  const frame = useCurrentFrame();
  const isLong = setup.direction === "LONG";
  const directionColor = isLong ? COLORS.bull : COLORS.bear;

  const headerEntrance = interpolate(
    frame,
    [revealStartFrame, revealStartFrame + 16],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  const ringStart = revealStartFrame + 70;
  const ringProgress = interpolate(
    frame,
    [ringStart, ringStart + 40],
    [0, setup.setupScore / 10],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const ringValue = interpolate(
    frame,
    [ringStart, ringStart + 40],
    [0, setup.setupScore],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <div
      style={{
        width,
        background: COLORS.surface,
        border: `1px solid ${COLORS.border}`,
        borderRadius: RADIUS.xl,
        boxShadow: SHADOW.lg,
        padding: SPACING.lg,
        opacity: headerEntrance,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: SPACING.md,
        }}
      >
        <span
          style={{
            fontFamily: FONTS.display,
            fontSize: 38,
            fontWeight: 600,
            color: COLORS.textPrimary,
          }}
        >
          {setup.symbol}
        </span>
        <span
          style={{
            fontFamily: FONTS.ui,
            fontWeight: 700,
            fontSize: 20,
            letterSpacing: 0.6,
            color: directionColor,
            background: isLong ? COLORS.bullBg : COLORS.bearBg,
            border: `1px solid ${directionColor}`,
            borderRadius: RADIUS.full,
            padding: "8px 20px",
          }}
        >
          {setup.direction}
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: SPACING.sm,
          marginBottom: SPACING.md,
        }}
      >
        <StatCard
          label="Entry"
          value={setup.entry}
          valuePrefix="$"
          revealStartFrame={revealStartFrame + 10}
          accentColor={COLORS.accent}
        />
        <StatCard
          label="Risk : Reward"
          value={setup.riskReward}
          revealStartFrame={revealStartFrame + 18}
          accentColor={COLORS.accent}
        />
        <StatCard
          label="Stop-loss"
          value={setup.stopLoss}
          valuePrefix="$"
          revealStartFrame={revealStartFrame + 26}
          accentColor={COLORS.bear}
        />
        <StatCard
          label="Take-profit"
          value={setup.takeProfit}
          valuePrefix="$"
          revealStartFrame={revealStartFrame + 34}
          accentColor={COLORS.bull}
        />
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: SPACING.md,
          paddingTop: SPACING.sm,
          borderTop: `1px solid ${COLORS.border}`,
        }}
      >
        <div style={{ position: "relative", width: 96, height: 96 }}>
          <HighlightRing
            progress={ringProgress}
            size={96}
            strokeWidth={8}
            color={COLORS.accent}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: FONTS.mono,
              fontSize: 26,
              fontWeight: 600,
              color: COLORS.textPrimary,
            }}
          >
            {ringValue.toFixed(1)}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span
            style={{
              fontFamily: FONTS.ui,
              fontSize: 16,
              fontWeight: 600,
              color: COLORS.textTertiary,
              textTransform: "uppercase",
              letterSpacing: 0.5,
            }}
          >
            Setup score
          </span>
          <span
            style={{
              fontFamily: FONTS.ui,
              fontSize: 18,
              color: COLORS.textSecondary,
              maxWidth: 420,
              lineHeight: 1.35,
            }}
          >
            Illustrative example only — not financial advice.
          </span>
        </div>
      </div>
    </div>
  );
};
