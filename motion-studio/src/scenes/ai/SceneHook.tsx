import React from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, AI_COPY, FONTS, VIDEO } from "../../theme-trading";
import { GridBackground } from "../../components/GridBackground";
import { Glow } from "../../components/Glow";
import { LiveCandleChart } from "../../components/ai/LiveCandleChart";
import { KineticHeadline } from "../../components/ai/KineticHeadline";
import { ROLLING_CANDLES } from "../../data/tradingData";

/**
 * Scene 1 — Hook (0-4s).
 * Nearly black → a live BTC candlestick chart streams in (candles fill
 * left-to-right, then keep rolling), the camera pushes in slowly, and the
 * headline lands word-by-word with "AI" accented. First 2 seconds are pure
 * chart motion so the cut has something to hold the eye.
 */
export const SceneHook: React.FC = () => {
  const frame = useCurrentFrame();

  const chartOpacity = interpolate(frame, [0, 26], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Slow cinematic push-in toward the chart.
  const zoom = interpolate(frame, [0, 118], [1, 1.09], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.quad),
  });
  const panY = interpolate(frame, [0, 118], [0, -26], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.quad),
  });

  const tagIn = interpolate(frame, [6, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const pulse = (Math.sin(frame / 7) + 1) / 2;

  const chartWidth = VIDEO.width - 100;
  const chartHeight = 520;

  return (
    <AbsoluteFill style={{ background: AI_COLORS.ink }}>
      <AbsoluteFill style={{ transform: `scale(${zoom}) translateY(${panY}px)` }}>
        <GridBackground opacity={0.55} />
        <Glow x="50%" y="34%" size={1100} color={AI_COLORS.accentGlow} opacity={0.22 * chartOpacity} />

        {/* Full-bleed readability gradient under the chart band */}
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 220,
            bottom: 0,
            background:
              "linear-gradient(180deg, rgba(5,7,12,0) 0%, rgba(5,7,12,0.55) 55%, rgba(5,7,12,0.94) 78%, rgba(5,7,12,1) 100%)",
            pointerEvents: "none",
            opacity: chartOpacity,
          }}
        />

        {/* Live chart band */}
        <div
          style={{
            position: "absolute",
            top: 300,
            left: 50,
            width: chartWidth,
            height: chartHeight,
            opacity: chartOpacity,
          }}
        >
          <LiveCandleChart
            candles={ROLLING_CANDLES}
            width={chartWidth}
            height={chartHeight}
            windowSize={34}
            revealStartFrame={4}
            rollInterval={9}
          />
        </div>

        {/* Headline below the chart */}
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "flex-end",
            paddingBottom: 470,
          }}
        >
          <KineticHeadline
            text={AI_COPY.hookHeadline}
            revealStartFrame={24}
            staggerFrames={5}
            accentWords={["AI"]}
            fontSize={88}
            maxWidth={960}
            glow
          />
        </AbsoluteFill>
      </AbsoluteFill>

      {/* Top status tag */}
      <div
        style={{
          position: "absolute",
          top: 150,
          left: 64,
          right: 64,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: tagIn,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 9,
              height: 9,
              borderRadius: 9,
              background: AI_COLORS.bull,
              boxShadow: `0 0 ${6 + pulse * 10}px ${AI_COLORS.bull}`,
            }}
          />
          <span
            style={{
              fontFamily: FONTS.mono,
              fontSize: 22,
              letterSpacing: 1.4,
              color: AI_COLORS.textSecondary,
            }}
          >
            {AI_COPY.hookLiveTag}
          </span>
        </div>
        <span
          style={{
            fontFamily: FONTS.mono,
            fontSize: 18,
            letterSpacing: 1.6,
            color: AI_COLORS.textTertiary,
          }}
        >
          AGENT · EXPERIMENT 001
        </span>
      </div>
    </AbsoluteFill>
  );
};
