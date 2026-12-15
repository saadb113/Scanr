import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { COLORS } from "../theme";
import type { Candle } from "../data/mockData";

/**
 * CandlestickChart
 * =================
 * Draws an SVG candlestick series that animates in left-to-right, one candle
 * at a time (each candle grows from its close-to-open midpoint), driven by
 * `useCurrentFrame()` so it is frame-deterministic. Values in `candles` are
 * on an arbitrary 0–100 scale and get normalized to `height` automatically.
 */
export const CandlestickChart: React.FC<{
  candles: Candle[];
  width: number;
  height: number;
  revealStartFrame?: number;
  perCandleFrames?: number;
  bullColor?: string;
  bearColor?: string;
}> = ({
  candles,
  width,
  height,
  revealStartFrame = 0,
  perCandleFrames = 3,
  bullColor = COLORS.bull,
  bearColor = COLORS.bear,
}) => {
  const frame = useCurrentFrame();

  const allValues = candles.flatMap((c) => [c.open, c.high, c.low, c.close]);
  const min = Math.min(...allValues);
  const max = Math.max(...allValues);
  const pad = (max - min) * 0.15;
  const scaledMin = min - pad;
  const scaledMax = max + pad;

  const toY = (v: number) =>
    height - ((v - scaledMin) / (scaledMax - scaledMin)) * height;

  const slotWidth = width / candles.length;
  const bodyWidth = Math.max(4, slotWidth * 0.5);

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {/* Reference gridlines */}
      {[0.25, 0.5, 0.75].map((f) => (
        <line
          key={f}
          x1={0}
          x2={width}
          y1={height * f}
          y2={height * f}
          stroke={COLORS.borderSubtle}
          strokeWidth={1}
        />
      ))}

      {candles.map((candle, i) => {
        const localStart = revealStartFrame + i * perCandleFrames;
        const grow = interpolate(frame, [localStart, localStart + 10], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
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

        // Grow the body from its midpoint outward, and fade the wick in.
        const mid = (bodyTopFull + bodyBottomFull) / 2;
        const bodyHeight = bodyHeightFull * grow;
        const bodyTop = mid - bodyHeight / 2;

        return (
          <g key={i} opacity={Math.min(1, grow * 2)}>
            <line
              x1={cx}
              x2={cx}
              y1={highY}
              y2={lowY}
              stroke={color}
              strokeWidth={2}
              opacity={0.7}
            />
            <rect
              x={cx - bodyWidth / 2}
              y={bodyTop}
              width={bodyWidth}
              height={bodyHeight}
              fill={color}
              rx={2}
            />
          </g>
        );
      })}
    </svg>
  );
};
