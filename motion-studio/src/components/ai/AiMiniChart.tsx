import React, { useMemo } from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS } from "../../theme-trading";
import type { Candle } from "../../data/tradingData";

/**
 * AiMiniChart
 * ============
 * Small candlestick chart for the terminal scene with animated analytical
 * overlays: an entry marker, a stop-loss line, and a take-profit line.
 * All lines draw left-to-right after the candles fill in, and each carries
 * a right-aligned price label. The "now" position (entry) also gets a
 * pulsing marker dot. Values share the 0-100 scale with the candles.
 */
export const AiMiniChart: React.FC<{
  candles: Candle[];
  width: number;
  height: number;
  candleRevealAt?: number;
  entry?: { value: number; label: string; price: string };
  stop?: { value: number; label: string; price: string };
  target?: { value: number; label: string; price: string };
  linesStartFrame?: number;
}> = ({
  candles,
  width,
  height,
  candleRevealAt = 0,
  entry,
  stop,
  target,
  linesStartFrame = 10,
}) => {
  const frame = useCurrentFrame();
  const e = frame - candleRevealAt;

  const [scaledMin, scaledMax] = useMemo(() => {
    const all = candles.flatMap((c) => [c.open, c.high, c.low, c.close]);
    const levels = [entry?.value, stop?.value, target?.value].filter(
      (v): v is number => v !== undefined,
    );
    const min = Math.min(...all, ...levels);
    const max = Math.max(...all, ...levels);
    const pad = (max - min) * 0.08;
    return [min - pad, max + pad];
  }, [candles, entry, stop, target]);

  const toY = (v: number): number =>
    height - ((v - scaledMin) / (scaledMax - scaledMin)) * height;

  const slotWidth = width / candles.length;
  const bodyWidth = Math.max(5, slotWidth * 0.46);

  const entryX = (candles.length - 1) * slotWidth + slotWidth / 2;
  const entryY = entry ? toY(entry.value) : height;

  const lineAnim = (offset: number): number =>
    entry ? interpolate(frame, [linesStartFrame + offset, linesStartFrame + offset + 18], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }) : 0;

  const pulse = (Math.sin(frame / 6) + 1) / 2;
  const markerAppears = interpolate(frame, [linesStartFrame + 34, linesStartFrame + 44], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <defs>
        <linearGradient id="mini-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={AI_COLORS.accent} stopOpacity="0.14" />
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

      {candles.map((candle, i) => {
        const grow = interpolate(e, [i * 3, i * 3 + 9], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        if (grow <= 0) return null;

        const isBull = candle.close >= candle.open;
        const color = isBull ? AI_COLORS.bull : AI_COLORS.bear;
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

        return (
          <g key={i} opacity={Math.min(1, grow * 2.2)}>
            <line
              x1={cx}
              x2={cx}
              y1={highY}
              y2={lowY}
              stroke={color}
              strokeWidth={2}
              opacity={0.65}
            />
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

      {/* Stop-loss line (red) */}
      {stop ? (
        <LevelLine
          progress={lineAnim(0)}
          y={toY(stop.value)}
          width={width}
          color={AI_COLORS.bear}
          label={stop.label}
          price={stop.price}
          dashed
        />
      ) : null}

      {/* Take-profit line (green) */}
      {target ? (
        <LevelLine
          progress={lineAnim(10)}
          y={toY(target.value)}
          width={width}
          color={AI_COLORS.bull}
          label={target.label}
          price={target.price}
          dashed
        />
      ) : null}
      {/* Entry marker + vertical tick */}
      {entry ? (
        <g opacity={markerAppears}>
          <line
            x1={entryX}
            x2={entryX}
            y1={entryY - 16}
            y2={entryY + 16}
            stroke={AI_COLORS.accentBright}
            strokeWidth={3}
          />
          <circle
            cx={entryX}
            cy={entryY}
            r={6 + pulse * 3}
            fill={AI_COLORS.accent}
            opacity={0.85}
          />
        </g>
      ) : null}
    </svg>
  );
};

const LevelLine: React.FC<{
  progress: number;
  y: number;
  width: number;
  color: string;
  label: string;
  price: string;
  dashed?: boolean;
}> = ({ progress, y, width, color, label, price, dashed }) => {
  if (progress <= 0) return null;

  const labelWidth = 218;
  const labelProgress = Math.max(0, Math.min(1, (progress - 0.65) / 0.35));

  return (
    <g>
      <line
        x1={0}
        x2={width * progress}
        y1={y}
        y2={y}
        stroke={color}
        strokeWidth={2}
        strokeDasharray={dashed ? "8 6" : undefined}
      />
      <g opacity={labelProgress}>
        <rect
          x={width - labelWidth}
          y={y - 18}
          width={labelWidth}
          height={36}
          rx={RADIUS.sm}
          fill="rgba(2,3,10,0.82)"
          stroke={color}
          strokeWidth={1}
        />
        <text
          x={width - labelWidth + 12}
          y={y + 6}
          fontFamily={FONTS.ui}
          fontSize={14}
          fontWeight={700}
          letterSpacing="0.8"
          fill={color}
        >
          {label}
        </text>
        <text
          x={width - 12}
          y={y + 6}
          textAnchor="end"
          fontFamily={FONTS.mono}
          fontSize={16}
          fontWeight={500}
          fill="rgba(255,255,255,0.9)"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {price}
        </text>
      </g>
    </g>
  );
};
