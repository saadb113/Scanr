import React from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, AI_COPY, FONTS, RADIUS, VIDEO } from "../../theme-trading";
import { GridBackground } from "../../components/GridBackground";
import { Glow } from "../../components/Glow";
import { AiMiniChart } from "../../components/ai/AiMiniChart";
import { SetupPanel } from "../../components/ai/SetupPanel";
import { PipelineSteps } from "../../components/ai/PipelineSteps";
import { TradeExecution } from "../../components/ai/TradeExecution";
import { AiCaption } from "../../components/ai/AiCaption";
import {
  SETUP_CANDLES,
  SETUP_FIELDS,
  SETUP_LEVELS,
} from "../../data/tradingData";

/**
 * Scene 3 — What the agent does (10-18s).
 * A trading terminal: price fills in, the pipeline lights up ANALYZE →
 * MANAGE RISK → EXECUTE, the setup fields (entry / stop / target / size /
 * risk) reveal one by one, stop-loss + take-profit lines draw on the chart,
 * and a (simulated) order gets placed. Illustrative data only.
 */
const CONTENT_WIDTH = VIDEO.width - 100;

const PIPELINE_STEPS = ["Analyze", "Manage Risk", "Execute"];
const PIPELINE_AT = [12, 92, 160];

export const SceneTerminal: React.FC = () => {
  const frame = useCurrentFrame();

  const titleIn = interpolate(frame, [4, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const chartIn = interpolate(frame, [8, 26], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ background: AI_COLORS.canvas }}>
      <GridBackground opacity={0.4} />
      <Glow x="50%" y="30%" size={1000} color={AI_COLORS.accentGlow} opacity={0.16} />

      <AbsoluteFill style={{ alignItems: "center" }}>
        {/* Title */}
        <div
          style={{
            position: "absolute",
            top: 128,
            display: "flex",
            alignItems: "center",
            gap: 16,
            opacity: titleIn,
          }}
        >
          <span
            style={{
              fontFamily: FONTS.mono,
              fontSize: 22,
              letterSpacing: 1.6,
              color: AI_COLORS.textSecondary,
            }}
          >
            {AI_COPY.terminalSim} · BTC/USDT
          </span>
          <span
            style={{
              fontFamily: FONTS.ui,
              fontSize: 14,
              fontWeight: 800,
              letterSpacing: 1,
              color: AI_COLORS.textTertiary,
              border: `1px solid ${AI_COLORS.border}`,
              background: AI_COLORS.surface,
              borderRadius: RADIUS.full,
              padding: "4px 12px",
            }}
          >
            SIM
          </span>
        </div>

        {/* Chart panel */}
        <div
          style={{
            position: "absolute",
            top: 228,
            width: CONTENT_WIDTH,
            height: 420,
            background: AI_COLORS.surface,
            border: `1px solid ${AI_COLORS.border}`,
            borderRadius: RADIUS.lg,
            padding: 24,
            boxSizing: "border-box",
            opacity: chartIn,
            transform: `translateY(${interpolate(chartIn, [0, 1], [30, 0])}px)`,
          }}
        >
          <AiMiniChart
            candles={SETUP_CANDLES}
            width={CONTENT_WIDTH - 48}
            height={368}
            candleRevealAt={12}
            entry={SETUP_LEVELS.entry}
            stop={SETUP_LEVELS.stop}
            target={SETUP_LEVELS.target}
            linesStartFrame={100}
          />
        </div>

        {/* Setup fields */}
        <div style={{ position: "absolute", top: 706, width: CONTENT_WIDTH }}>
          <SetupPanel fields={SETUP_FIELDS} width={CONTENT_WIDTH} revealStartFrame={64} staggerFrames={17} />
        </div>

        {/* Pipeline */}
        <div style={{ position: "absolute", top: 1196, width: CONTENT_WIDTH }}>
          <PipelineSteps steps={PIPELINE_STEPS} thresholds={PIPELINE_AT} width={CONTENT_WIDTH} />
        </div>

        {/* Execution band (anchored low, above the caption) */}
        <div
          style={{
            position: "absolute",
            top: 1436,
            width: CONTENT_WIDTH,
            display: "flex",
            justifyContent: "center",
            transform: `translateY(${interpolate(frame, [150, 170], [14, 0], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.out(Easing.cubic),
            })}px)`,
          }}
        >
          <TradeExecution revealStartFrame={150} pressAtFrame={182} width={CONTENT_WIDTH - 60} />
        </div>
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: 60,
        }}
      >
        <AiCaption
          text="Illustrative example only — not financial advice"
          variant="tag"
          revealStartFrame={40}
          accentText="Illustrative example only"
          accentColor={AI_COLORS.accentBright}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
