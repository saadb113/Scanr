import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { AI_COLORS, AI_COPY, FONTS, VIDEO } from "../../theme-trading";
import { GridBackground } from "../../components/GridBackground";
import { KineticHeadline } from "../../components/ai/KineticHeadline";
import { HumanPanel, AgentPanel } from "../../components/ai/ai-verse";

/**
 * Scene 4 — Human vs AI (18-25s).
 * Split-screen comparison: HUMAN TRADER stacked over AI AGENT with a
 * flowing divider and a VS chip between them. The question lands last and
 * is never answered — suspense, not a verdict.
 */
const PANEL_WIDTH = VIDEO.width - 100;

export const SceneVersus: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const dividerDraw = interpolate(frame, [16, 44], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const vsPop = Math.max(
    0,
    Math.min(
      1,
      spring({
        frame: frame - 58,
        fps,
        config: { damping: 15, mass: 0.55, stiffness: 170 },
      }),
    ),
  );
  const questionPulse = 1 - (Math.sin(frame / 9) + 1) / 2 * 0.5;

  return (
    <AbsoluteFill style={{ background: AI_COLORS.canvas }}>
      <GridBackground opacity={0.3} />

      <AbsoluteFill style={{ alignItems: "center" }}>
        {/* Human (top) */}
        <div style={{ position: "absolute", top: 172, width: PANEL_WIDTH }}>
          <HumanPanel width={PANEL_WIDTH} revealAt={2} />
        </div>

        {/* Agent (bottom) */}
        <div style={{ position: "absolute", top: 914, width: PANEL_WIDTH }}>
          <AgentPanel width={PANEL_WIDTH} revealAt={26} />
        </div>

        {/* Flowing divider + VS chip */}
        <div style={{ position: "absolute", top: 830, left: 50, width: PANEL_WIDTH, height: 100 }}>
          <div style={{ transform: `scale(${dividerDraw})`, transformOrigin: "center" }}>
            <DividerLine width={PANEL_WIDTH} />
          </div>
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              transform: `translate(-50%, -50%) scale(${0.6 + vsPop * 0.4})`,
              width: 96,
              height: 96,
              borderRadius: 96,
              background: AI_COLORS.surface,
              border: `2px solid ${AI_COLORS.accentBorder}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: `0 0 40px ${AI_COLORS.accentGlow}`,
              opacity: vsPop,
            }}
          >
            <span
              style={{
                fontFamily: FONTS.display,
                fontWeight: 700,
                fontSize: 34,
                letterSpacing: 2,
                color: AI_COLORS.accentBright,
              }}
            >
              VS
            </span>
          </div>
        </div>

        {/* Question */}
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "flex-end",
            paddingBottom: 96,
            transform: `scale(${questionPulse})`,
            transformOrigin: "center bottom",
          }}
        >
          <KineticHeadline
            text={AI_COPY.versusQuestion}
            revealStartFrame={124}
            staggerFrames={4}
            accentWords={["DECISIONS"]}
            accentColor={AI_COLORS.accent}
            fontSize={80}
            maxWidth={940}
            glow
          />
        </AbsoluteFill>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const DividerLine: React.FC<{ width: number }> = ({ width }) => {
  const frame = useCurrentFrame();
  return (
    <svg width={width} height={100}>
      <defs>
        <linearGradient id="vs-flow" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={AI_COLORS.accent} stopOpacity="0.15" />
          <stop offset="18%" stopColor={AI_COLORS.accent} stopOpacity="0.85" />
          <stop offset="50%" stopColor={AI_COLORS.cyan} stopOpacity="1" />
          <stop offset="82%" stopColor={AI_COLORS.accent} stopOpacity="0.85" />
          <stop offset="100%" stopColor={AI_COLORS.accent} stopOpacity="0.15" />
        </linearGradient>
      </defs>
      <line
        x1={0}
        x2={width}
        y1={50}
        y2={50}
        stroke="url(#vs-flow)"
        strokeWidth={3}
        strokeDasharray="16 10"
        strokeDashoffset={-frame * 1.2}
      />
    </svg>
  );
};
