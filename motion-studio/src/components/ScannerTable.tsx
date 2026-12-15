import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { COLORS, FONTS, RADIUS, SPACING } from "../theme";
import type { ScannerRow } from "../data/mockData";
import { HighlightRing } from "./HighlightRing";

/**
 * ScannerTable
 * =============
 * Animates a list of coin rows into view (staggered slide + fade), then
 * highlights one "candidate" row with a HighlightRing outline + badge.
 *
 * All timing is relative to this component's own mount frame via
 * `useCurrentFrame()` — safe inside a `<Sequence>`/`<TransitionSeries.Sequence>`
 * where frame 0 is the scene's own start, so no frame math needs to leak
 * into the caller.
 *
 * Props:
 * - `rows`: data to render (see `src/data/mockData.ts`).
 * - `revealStartFrame` / `staggerFrames`: when the first row starts
 *   animating in, and the delay between each subsequent row.
 * - `highlightStartFrame`: when the highlight ring/badge appears on the
 *   row flagged `highlighted: true`.
 * - `width`: the pixel width of the space this table renders into (e.g. the
 *   TerminalWindow's own width) — used to size the HighlightRing outline
 *   exactly to a row's bounds.
 */
export const ScannerTable: React.FC<{
  rows: ScannerRow[];
  width: number;
  revealStartFrame?: number;
  staggerFrames?: number;
  highlightStartFrame?: number;
}> = ({
  rows,
  width,
  revealStartFrame = 0,
  staggerFrames = 7,
  highlightStartFrame = 70,
}) => {
  const frame = useCurrentFrame();
  const rowWidth = width - SPACING.md * 2;

  return (
    <div style={{ padding: SPACING.md }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "2.1fr 1.3fr 0.9fr 0.9fr",
          padding: `0 ${SPACING.sm}px ${SPACING.xs}px`,
          fontFamily: FONTS.ui,
          fontSize: 16,
          fontWeight: 600,
          color: COLORS.textTertiary,
          textTransform: "uppercase",
          letterSpacing: 0.6,
        }}
      >
        <span>Symbol</span>
        <span style={{ textAlign: "right" }}>Price</span>
        <span style={{ textAlign: "right" }}>24h</span>
        <span style={{ textAlign: "right" }}>RSI</span>
      </div>

      {rows.map((row, i) => {
        const localStart = revealStartFrame + i * staggerFrames;
        const entrance = interpolate(
          frame,
          [localStart, localStart + 16],
          [0, 1],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        );
        const translateX = interpolate(entrance, [0, 1], [48, 0]);

        const rsiCountEnd = localStart + 24;
        const rsiValue = Math.round(
          interpolate(frame, [localStart + 6, rsiCountEnd], [0, row.rsi], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        );

        const highlightLocalStart = highlightStartFrame;
        const highlightProgress = row.highlighted
          ? interpolate(
              frame,
              [highlightLocalStart, highlightLocalStart + 20],
              [0, 1],
              { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
            )
          : 0;

        const rsiColor =
          row.rsi >= 70 ? COLORS.bear : row.rsi <= 35 ? COLORS.bull : COLORS.textPrimary;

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
            {row.highlighted && highlightProgress > 0 ? (
              <HighlightRing
                progress={highlightProgress}
                shape="rect"
                width={rowWidth}
                height={78}
                radius={RADIUS.md}
                strokeWidth={3}
                glow
              />
            ) : null}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "2.1fr 1.3fr 0.9fr 0.9fr",
                alignItems: "center",
                padding: `${SPACING.sm}px`,
                borderRadius: RADIUS.md,
                background: row.highlighted
                  ? COLORS.accentSoft
                  : COLORS.elevated,
                border: `1px solid ${
                  row.highlighted ? COLORS.accentBorder : COLORS.border
                }`,
              }}
            >
              <div
                style={{
                  fontFamily: FONTS.display,
                  fontWeight: 600,
                  fontSize: 24,
                  color: COLORS.textPrimary,
                  display: "flex",
                  alignItems: "center",
                  gap: SPACING.xs,
                }}
              >
                {row.symbol}
                {row.highlighted && highlightProgress > 0.6 ? (
                  <span
                    style={{
                      fontFamily: FONTS.ui,
                      fontSize: 13,
                      fontWeight: 700,
                      color: COLORS.canvas,
                      background: COLORS.accent,
                      borderRadius: RADIUS.full,
                      padding: "3px 10px",
                      letterSpacing: 0.4,
                      opacity: interpolate(
                        frame,
                        [highlightLocalStart + 12, highlightLocalStart + 20],
                        [0, 1],
                        { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
                      ),
                    }}
                  >
                    SETUP
                  </span>
                ) : null}
              </div>
              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 22,
                  textAlign: "right",
                  color: COLORS.textPrimary,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {row.price}
              </div>
              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 20,
                  textAlign: "right",
                  color: row.direction === "up" ? COLORS.bull : COLORS.bear,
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
