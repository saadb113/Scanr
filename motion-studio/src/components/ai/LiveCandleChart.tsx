import React, { useMemo } from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS } from "../../theme-trading";
import type { Candle } from "../../data/tradingData";
import { formatUsd } from "./helpers";

/**
 * LiveCandleChart
 * ================
 * A candlestick chart that reads like a live stream:
 *   1. fill phase — candles appear left-to-right quickly (2 frames apart),
 *   2. roll phase — a new candle enters on the right every `rollInterval`
 *      frames, shifting the window forward through `candles` (all data is
 *      deterministic, so renders are frame-identical).
 * Also draws a dashed last-price line + a ticking price tag, plus a soft
 * area gradient under the close path. Values are on the arbitrary 0-100
 * scale used across this studio's chart components and are normalized over
 * the full series so the drawing never jumps as the window rolls.
 */
export const LiveCandleChart: React.FC<{
  candles: Candle[];
  width: number;
  height: number;
  windowSize?: number;
  fillStep?: number;
  rollInterval?: number;
  revealStartFrame?: number;
  bullColor?: string;
  bearColor?: string;
  showPriceLine?: boolean;
}> = ({
  candles,
  width,
  height,
  windowSize = 42,
  fillStep = 2,
  rollInterval = 9,
  revealStartFrame = 0,
  bullColor = AI_COLORS.bull,
  bearColor = AI_COLORS.bear,
  showPriceLine = true,
}) => {
  const frame = useCurrentFrame();
  const e = frame - revealStartFrame;

  const [scaledMin, scaledMax] = useMemo(() => {
    const all = candles.flatMap((c) => [c.open, c.high, c.low, c.close]);
    const min = Math.min(...all);
    const max = Math.max(...all);
    const pad = (max - min) * 0.12;
    return [min - pad, max + pad];
  }, [candles]);

  const fillEnd = (windowSize - 1) * fillStep;
  const shift =
    e <= fillEnd ? 0 : Math.max(0, Math.floor((e - fillEnd) / rollInterval));

  const visible: Candle[] = [];
  for (let k = 0; k < windowSize; k += 1) {
    const g = shift + k;
    if (g < candles.length) visible.push(candles[g]);
  }

  // Local frame at which global candle g first appears.
  const appearLocal = (g: number): number =>
    g < windowSize ? g * fillStep : fillEnd + (g - windowSize + 1) * rollInterval;

  const toY = (v: number): number =>
    height - ((v - scaledMin) / (scaledMax - scaledMin)) * height;

  const slotWidth = width / windowSize;
  const bodyWidth = Math.max(5, slotWidth * 0.52);

  const headIndex = visible.length - 1;

  // Close polyline for the area gradient.
  const closePath =
    visible
      .map(
        (c, i) =>
          `${i === 0 ? "M" : "L"} ${i * slotWidth + slotWidth / 2} ${toY(c.close).toFixed(1)}`,
      )
      .join(" ") || "";

  const lastY = headIndex >= 0 ? toY(visible[headIndex].close) : height / 2;
  const priceLineOpacity = interpolate(
    e,
    [fillEnd - 6, fillEnd + 10],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  // Ticking price derived from the head candle (deterministic). Mapping keeps
  // the ticker in the 61k-64k band so it stays consistent with the scanner
  // scene's BTC price.
  const headClose = headIndex >= 0 ? visible[headIndex].close : 50;
  const displayPrice = formatUsd(56000 + headClose * 118);

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <defs>
        <linearGradient id="live-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={AI_COLORS.accent} stopOpacity="0.16" />
          <stop offset="100%" stopColor={AI_COLORS.accent} stopOpacity="0" />
        </linearGradient>
      </defs>

      {[0.25, 0.5, 0.75].map((f) => (
        <line
          key={f}
          x1={0}
          x2={width}
          y1={height * f}
          y2={height * f}
          stroke={AI_COLORS.borderSubtle}
          strokeWidth={1}
        />
      ))}

      {closePath ? (
        <path
          d={`${closePath} L ${((visible.length - 1) * slotWidth) + slotWidth / 2} ${height} L ${slotWidth / 2} ${height} Z`}
          fill="url(#live-area)"
          opacity={priceLineOpacity * 0.9}
        />
      ) : null}

      {visible.map((candle, i) => {
        const g = shift + i;
        const grow = interpolate(
          e,
          [appearLocal(g), appearLocal(g) + 9],
          [0, 1],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        );
        if (grow <= 0) return null;

        const isBull = candle.close >= candle.open;
        const color = isBull ? bullColor : bearColor;
        const cx = i * slotWidth + slotWidth / 2;

        const openY = toY(candle.open);
        const closeY = toY(candle.close);
        const highY = toY(candle.high);
        const lowY = toY(candle.low);
        const bodyTopFull = Math.min(openY, closeY);
        const bodyBottomFull = Math.max(openY, closeY);
        const bodyHeightFull = Math.max(2, bodyBottomFull - bodyTopFull);
        const mid = (bodyTopFull + bodyBottomFull) / 2;
        const bodyHeight = bodyHeightFull * grow;
        const bodyTop = mid - bodyHeight / 2;

        const isHead = i === headIndex;

        return (
          <g key={g} opacity={Math.min(1, grow * 2.2)}>
            {isHead ? (
              <line
                x1={cx}
                x2={cx}
                y1={highY}
                y2={lowY}
                stroke={color}
                strokeWidth={2.5}
                opacity={0.95}
              />
            ) : (
              <line
                x1={cx}
                x2={cx}
                y1={highY}
                y2={lowY}
                stroke={color}
                strokeWidth={2}
                opacity={0.65}
              />
            )}
            <rect
              x={cx - bodyWidth / 2}
              y={bodyTop}
              width={bodyWidth}
              height={Math.max(2, bodyHeight)}
              fill={color}
              rx={1.5}
            />
          </g>
        );
      })}

      {showPriceLine && priceLineOpacity > 0 && visible.length > 0 ? (
        <g opacity={priceLineOpacity}>
          <line
            x1={0}
            x2={width}
            y1={lastY}
            y2={lastY}
            stroke={AI_COLORS.accentBright}
            strokeWidth={1.5}
            strokeDasharray="7 6"
          />
          <rect
            x={width - 148}
            y={lastY - 21}
            width={148}
            height={42}
            rx={RADIUS.sm}
            fill={AI_COLORS.overlay}
            stroke={AI_COLORS.accentBorder}
            strokeWidth={1}
          />
          <text
            x={width - 12}
            y={lastY + 7}
            textAnchor="end"
            fontFamily={FONTS.mono}
            fontSize={21}
            fontWeight={500}
            fill={AI_COLORS.accentBright}
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {displayPrice}
          </text>
        </g>
      ) : null}
    </svg>
  );
};
