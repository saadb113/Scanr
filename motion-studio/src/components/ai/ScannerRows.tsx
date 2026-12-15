import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS, SPACING } from "../../theme-trading";
import type { ScannerRowAi } from "../../data/tradingData";
import { HighlightRing } from "../HighlightRing";
import { Sparkline } from "./Sparkline";
import { tickIndex } from "./helpers";

/**
 * ScannerRows
 * ============
 * The crypto market scanner rows: staggered slide-in entrance, prices that
 * tick through a deterministic cycle, RSI counters counting up, a mini
 * sparkline per row, and one highlighted "candidate" row outlined by a
 * sweeping ring with a SETUP badge. Timing is scene-relative.
 */
export const ScannerRows: React.FC<{
  rows: ScannerRowAi[];
  width: number;
  revealStartFrame?: number;
  staggerFrames?: number;
  highlightFrame?: number;
}> = ({
  rows,
  width,
  revealStartFrame = 0,
  staggerFrames = 9,
  highlightFrame = 84,
}) => {
  const frame = useCurrentFrame();
  const rowWidth = width - SPACING.md * 2;

  return (
    <div style={{ padding: SPACING.md }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "2.2fr 1.5fr 1fr 0.75fr",
          padding: `0 ${SPACING.sm}px ${SPACING.xs}px`,
          fontFamily: FONTS.ui,
          fontSize: 16,
          fontWeight: 700,
          color: AI_COLORS.textTertiary,
          textTransform: "uppercase",
          letterSpacing: 0.8,
        }}
      >
        <span>Symbol</span>
        <span style={{ textAlign: "right" }}>Price</span>
        <span style={{ textAlign: "right" }}>24h</span>
        <span style={{ textAlign: "right" }}>RSI</span>
      </div>

      {rows.map((row, i) => {
        const localStart = revealStartFrame + i * staggerFrames;
        const entrance = interpolate(frame, [localStart, localStart + 16], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const translateX = interpolate(entrance, [0, 1], [56, 0]);

        const rsiValue = Math.round(
          interpolate(frame, [localStart + 6, localStart + 30], [0, row.rsi], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        );

        const highlighted = row.highlightSetup === true;
        const highlightProgress = highlighted
          ? interpolate(frame, [highlightFrame, highlightFrame + 22], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            })
          : 0;

        const rsiColor =
          row.rsi >= 70 ? AI_COLORS.bear : row.rsi <= 40 ? AI_COLORS.bull : AI_COLORS.textPrimary;

        const price = row.priceTicks[tickIndex(frame - localStart - 12, 14, row.priceTicks.length)];
        if (!price) {
          return null;
        }

        return (
          <div
            key={row.symbol}
            style={{
              opacity: entrance,
              transform: `translateX(${translateX}px)`,
              marginTop: SPACING.xs,
              position: "relative",
            }}
          >
            {highlighted && highlightProgress > 0 ? (
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: rowWidth,
                  height: 96,
                  filter: `drop-shadow(0 0 16px ${AI_COLORS.accentGlow})`,
                }}
              >
                <HighlightRing
                  progress={highlightProgress}
                  shape="rect"
                  width={rowWidth}
                  height={116}
                  radius={RADIUS.md}
                  strokeWidth={3}
                  glow={false}
                  color={AI_COLORS.accent}
                />
              </div>
            ) : null}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "2.2fr 1.5fr 1fr 0.75fr",
                alignItems: "center",
                padding: `${SPACING.sm}px ${SPACING.sm + 4}px`,
                borderRadius: RADIUS.md,
                background: highlighted
                  ? AI_COLORS.accentSoft
                  : AI_COLORS.elevated,
                border: `1px solid ${highlighted ? AI_COLORS.accentBorder : AI_COLORS.border}`,
                height: 116,
                boxSizing: "border-box",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  style={{
                    fontFamily: FONTS.display,
                    fontWeight: 600,
                    fontSize: 25,
                    color: AI_COLORS.textPrimary,
                  }}
                >
                  {row.symbol}
                </span>
                {highlighted && highlightProgress > 0.55 ? (
                  <span
                    style={{
                      fontFamily: FONTS.ui,
                      fontSize: 13,
                      fontWeight: 700,
                      color: AI_COLORS.canvas,
                      background: AI_COLORS.accent,
                      borderRadius: RADIUS.full,
                      padding: "3px 10px",
                      letterSpacing: 0.6,
                      opacity: interpolate(
                        frame,
                        [highlightFrame + 12, highlightFrame + 22],
                        [0, 1],
                        { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
                      ),
                    }}
                  >
                    SETUP
                  </span>
                ) : null}
                <Sparkline
                  points={row.spark}
                  width={120}
                  height={32}
                  revealStartFrame={localStart + 14}
                  color={row.direction === "up" ? AI_COLORS.bull : AI_COLORS.bear}
                />
              </div>

              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 23,
                  textAlign: "right",
                  color: AI_COLORS.textPrimary,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {price}
              </div>

              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 20,
                  textAlign: "right",
                  color: row.direction === "up" ? AI_COLORS.bull : AI_COLORS.bear,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {row.changePct}
              </div>

              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 22,
                  textAlign: "right",
                  color: rsiColor,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {rsiValue}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
