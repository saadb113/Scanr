import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS, RADIUS, SPACING } from "../../theme-trading";
import { AGENT_FEED, VERSUS_METRICS } from "../../data/tradingData";
import { CandlestickChart } from "../CandlestickChart";
import { CANDLES } from "../../data/mockData";
import { formatClock } from "./helpers";

const panelHeight = 640;

/**
 * HumanPanel
 * ===========
 * Left/top half of the versus scene: a trader at their desk — silhouette,
 * one cluttered chart station, and a time-on-charts clock ticking up.
 * Everything is dim and busy on purpose; no winner is ever implied.
 */
export const HumanPanel: React.FC<{ width: number; revealAt?: number }> = ({
  width,
  revealAt = 0,
}) => {
  const frame = useCurrentFrame();
  const e = frame - revealAt;

  const titleIn = interpolate(e, [4, 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const chartIn = interpolate(e, [14, 34], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const breathe = Math.sin(frame / 16) * 3;

  return (
    <div
      style={{
        width,
        height: panelHeight,
        background: AI_COLORS.surface,
        border: `1px solid ${AI_COLORS.border}`,
        borderRadius: RADIUS.lg,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        opacity: Math.min(1, interpolate(e, [0, 12], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })),
      }}
    >
      <PanelHeader
        left={
          <>
            <TradingSilhouette frame={breathe} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span
                style={{
                  fontFamily: FONTS.ui,
                  fontSize: 26,
                  fontWeight: 800,
                  letterSpacing: 1.4,
                  color: AI_COLORS.textSecondary,
                }}
              >
                {VERSUS_METRICS.human.title}
              </span>
              <span
                style={{
                  fontFamily: FONTS.ui,
                  fontSize: 15,
                  fontWeight: 600,
                  letterSpacing: 1.2,
                  color: AI_COLORS.textTertiary,
                }}
              >
                {VERSUS_METRICS.human.subtitle}
              </span>
            </div>
          </>
        }
        right={
          <div
            style={{
              fontFamily: FONTS.mono,
              fontSize: 22,
              color: AI_COLORS.textSecondary,
              fontVariantNumeric: "tabular-nums",
              opacity: titleIn,
            }}
          >
            TIME ON CHARTS {formatClock(15795 + frame / 30)}
          </div>
        }
      />

      <div style={{ flex: 1, position: "relative", opacity: chartIn, minWidth: 0 }}>
        {/* Cluttered station: two offset chart panels behind the main one */}
        <div
          style={{
            position: "absolute",
            right: 26,
            top: 22,
            width: 330,
            height: 200,
            background: AI_COLORS.overlay,
            border: `1px solid ${AI_COLORS.border}`,
            borderRadius: RADIUS.md,
            opacity: 0.65,
            transform: "rotate(1.6deg)",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 30,
            bottom: 30,
            width: 420,
            height: 180,
            background: AI_COLORS.overlay,
            border: `1px solid ${AI_COLORS.border}`,
            borderRadius: RADIUS.md,
            opacity: 0.6,
            transform: "rotate(-1.2deg)",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 48,
            top: 34,
            width: width - 96,
            height: 420,
            background: AI_COLORS.elevated,
            border: `1px solid ${AI_COLORS.borderStrong}`,
            borderRadius: RADIUS.md,
            padding: SPACING.sm,
          }}
        >
          <div
            style={{
              fontFamily: FONTS.mono,
              fontSize: 16,
              color: AI_COLORS.textTertiary,
              marginBottom: 8,
            }}
          >
            BTC/USDT · 15M
          </div>
          <CandlestickChart
            candles={CANDLES}
            width={width - 96 - SPACING.sm * 2}
            height={340}
            revealStartFrame={revealAt + 16}
            perCandleFrames={4}
          />
          {/* scribbled annotation */}
          <div
            style={{
              position: "absolute",
              right: 22,
              bottom: 44,
              fontFamily: FONTS.ui,
              fontSize: 15,
              fontWeight: 700,
              color: AI_COLORS.bear,
              border: `2px solid ${AI_COLORS.bear}`,
              borderRadius: RADIUS.sm,
              padding: "5px 12px",
              transform: "rotate(-3deg)",
              opacity: 0.85,
            }}
          >
            ??
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * AgentPanel
 * ===========
 * Bottom half of the versus scene: the AI agent's dashboard — a radar sweep
 * and a cycling activity feed, all crisp and calm. Frame-deterministic.
 */
export const AgentPanel: React.FC<{ width: number; revealAt?: number }> = ({
  width,
  revealAt = 0,
}) => {
  const frame = useCurrentFrame();
  const e = frame - revealAt;

  const activeIdx = Math.floor(Math.max(0, e - 30) / 22) % AGENT_FEED.length;
  const reviewing = 1842 + Math.floor(Math.max(0, e - 10) / 5);

  return (
    <div
      style={{
        width,
        height: panelHeight,
        background: AI_COLORS.surface,
        border: `1px solid ${AI_COLORS.accentBorder}`,
        borderRadius: RADIUS.lg,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        boxShadow: `0 0 60px ${AI_COLORS.accentSoft}`,
      }}
    >
      <PanelHeader
        left={
          <>
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: RADIUS.md,
                background: AI_COLORS.accentSoft,
                border: `1px solid ${AI_COLORS.accentBorder}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: FONTS.ui,
                fontWeight: 800,
                fontSize: 20,
                color: AI_COLORS.accent,
              }}
            >
              AI
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span
                style={{
                  fontFamily: FONTS.ui,
                  fontSize: 26,
                  fontWeight: 800,
                  letterSpacing: 1.4,
                  color: AI_COLORS.accentBright,
                }}
              >
                {VERSUS_METRICS.agent.title}
              </span>
              <span
                style={{
                  fontFamily: FONTS.ui,
                  fontSize: 15,
                  fontWeight: 600,
                  letterSpacing: 1.2,
                  color: AI_COLORS.textTertiary,
                }}
              >
                {VERSUS_METRICS.agent.subtitle}
              </span>
            </div>
          </>
        }
        right={
          <div
            style={{
              fontFamily: FONTS.mono,
              fontSize: 22,
              color: AI_COLORS.accentBright,
              fontVariantNumeric: "tabular-nums",
              opacity: interpolate(e, [10, 24], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              }),
            }}
          >
            SETUPS REVIEWED {reviewing.toLocaleString("en-US")}
          </div>
        }
      />

      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          gap: SPACING.lg,
          padding: SPACING.md,
          opacity: interpolate(e, [20, 36], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        <Radar size={210} />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          {AGENT_FEED.map((label, i) => {
            const rowIn = interpolate(e, [26 + i * 7, 40 + i * 7], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            });
            const isActive = i === activeIdx;
            const isPast = i < activeIdx;
            return (
              <div
                key={label}
                style={{
                  opacity: rowIn,
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: `${SPACING.xs + 2}px ${SPACING.sm}px`,
                  borderRadius: RADIUS.sm,
                  background: isActive ? AI_COLORS.accentSoft : "transparent",
                  border: `1px solid ${isActive ? AI_COLORS.accentBorder : AI_COLORS.borderSubtle}`,
                }}
              >
                <div
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: RADIUS.full,
                    background: isActive
                      ? AI_COLORS.accent
                      : isPast
                        ? AI_COLORS.bull
                        : "rgba(255,255,255,0.2)",
                    boxShadow: isActive ? `0 0 10px ${AI_COLORS.accentGlow}` : undefined,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontFamily: FONTS.mono,
                    fontSize: 20,
                    letterSpacing: 0.6,
                    color: isActive ? AI_COLORS.accentBright : AI_COLORS.textSecondary,
                  }}
                >
                  {label}
                  {isActive ? " ..." : ""}
                </span>
                {isPast ? (
                  <span
                    style={{
                      marginLeft: "auto",
                      fontFamily: FONTS.ui,
                      fontWeight: 800,
                      fontSize: 15,
                      color: AI_COLORS.bull,
                    }}
                  >
                    OK
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const PanelHeader: React.FC<{ left: React.ReactNode; right: React.ReactNode }> = ({
  left,
  right,
}) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      gap: 16,
      padding: `${SPACING.md}px ${SPACING.lg}px`,
      borderBottom: `1px solid ${AI_COLORS.border}`,
      background: AI_COLORS.elevated,
      flexShrink: 0,
    }}
  >
    {left}
    <div style={{ marginLeft: "auto" }}>{right}</div>
  </div>
);

const Radar: React.FC<{ size: number }> = ({ size }) => {
  const frame = useCurrentFrame();
  const deg = (frame * 2.6) % 360;
  const blipPhase = (Math.sin(frame / 9) + 1) / 2;

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: RADIUS.full,
        position: "relative",
        background: AI_COLORS.elevated,
        border: `1px solid ${AI_COLORS.accentBorder}`,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: size * 0.16,
          borderRadius: RADIUS.full,
          border: `1px solid ${AI_COLORS.borderSubtle}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: size * 0.34,
          borderRadius: RADIUS.full,
          border: `1px solid ${AI_COLORS.borderSubtle}`,
        }}
      />
      {/* sweep */}
      <div
        style={{
          position: "absolute",
          inset: 6,
          borderRadius: RADIUS.full,
          background: `conic-gradient(from ${deg}deg, ${AI_COLORS.accentGlow} 0deg, transparent 55deg)`,
          opacity: 0.85,
        }}
      />
      {/* center dot */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: "50%",
          width: 8,
          height: 8,
          borderRadius: RADIUS.full,
          background: AI_COLORS.accentBright,
          transform: "translate(-50%, -50%)",
        }}
      />
      {/* blip */}
      <div
        style={{
          position: "absolute",
          left: "68%",
          top: "26%",
          width: 10,
          height: 10,
          borderRadius: RADIUS.full,
          background: AI_COLORS.cyan,
          boxShadow: `0 0 ${4 + blipPhase * 12}px ${AI_COLORS.cyan}`,
          opacity: 0.4 + blipPhase * 0.6,
        }}
      />
    </div>
  );
};

const TradingSilhouette: React.FC<{ frame: number }> = ({ frame }) => (
  <svg width={52} height={52} viewBox="0 0 52 52">
    <g transform={`translate(0 ${frame})`}>
      <circle cx={26} cy={16} r={9} fill={AI_COLORS.overlay} stroke={AI_COLORS.borderStrong} strokeWidth={2} />
      <path
        d="M 8 50 C 8 34, 16 30, 26 30 C 36 30, 44 34, 44 50 Z"
        fill={AI_COLORS.overlay}
        stroke={AI_COLORS.borderStrong}
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </g>
  </svg>
);
