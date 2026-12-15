import React from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, AI_COPY, FONTS, RADIUS, SPACING, VIDEO } from "../../theme-trading";
import { GridBackground } from "../../components/GridBackground";
import { Glow } from "../../components/Glow";
import { AiWindow } from "../../components/ai/AiWindow";
import { ScannerRows } from "../../components/ai/ScannerRows";
import { ScanSweep } from "../../components/ai/ScanSweep";
import { AiCaption } from "../../components/ai/AiCaption";
import { SCANNER_ROWS_AI } from "../../data/tradingData";

/**
 * Scene 2 — Introducing the agent (4-10s).
 * A professional crypto market scanner: fictional BTC/ETH/SOL/XRP rows with
 * ticking prices, animated sparklines and RSI counters, a scanning line
 * sweeping the interface, then one candidate setup (ETH) getting ringed and
 * badged. Under the scanner, a small agent console logs the scanning
 * decisions as they happen.
 */
const WINDOW_WIDTH = VIDEO.width - 100;
const WINDOW_HEIGHT = 660;

type ConsoleLine = {
  prefix: string;
  pair: string;
  tail: string;
  highlight?: boolean;
  at: number;
};

const CONSOLE_LINES: ConsoleLine[] = [
  { prefix: "SCAN", pair: "BTC/USDT", tail: "no setup", at: 46 },
  { prefix: "SCAN", pair: "SOL/USDT", tail: "overbought", at: 66 },
  { prefix: "SCAN", pair: "ETH/USDT", tail: "CANDIDATE \u2713", highlight: true, at: 92 },
];

export const SceneScanner: React.FC = () => {
  const frame = useCurrentFrame();

  const windowIn = interpolate(frame, [0, 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const windowScale = interpolate(windowIn, [0, 1], [0.95, 1]);
  const drift = interpolate(frame, [0, 178], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.quad),
  });

  return (
    <AbsoluteFill style={{ background: AI_COLORS.canvas }}>
      <GridBackground opacity={0.4} />
      <Glow x="50%" y="40%" size={1200} color={AI_COLORS.accentGlow} opacity={0.2} />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-start",
          paddingTop: 292,
          transform: `scale(${1 + drift * 0.02})`,
        }}
      >
        <div style={{ opacity: windowIn, transform: `scale(${windowScale})`, display: "flex", flexDirection: "column", gap: 26 }}>
          <AiWindow title={AI_COPY.scannerTitle} width={WINDOW_WIDTH} height={WINDOW_HEIGHT} pillText={AI_COPY.scanningLabel}>
            <div style={{ position: "relative", height: "100%" }}>
              <ScannerRows
                rows={SCANNER_ROWS_AI}
                width={WINDOW_WIDTH}
                revealStartFrame={14}
                staggerFrames={9}
                highlightFrame={78}
              />
              <ScanSweep
                width={WINDOW_WIDTH}
                height={WINDOW_HEIGHT - 56}
                startFrame={6}
                passDuration={110}
              />
            </div>
          </AiWindow>

          {/* Agent decision console */}
          <div
            style={{
              width: WINDOW_WIDTH,
              background: AI_COLORS.surface,
              border: `1px solid ${AI_COLORS.border}`,
              borderRadius: RADIUS.lg,
              padding: `${SPACING.sm + 4}px ${SPACING.lg}px`,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {CONSOLE_LINES.map((line, i) => {
              const t = interpolate(frame, [line.at, line.at + 10], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              });
              if (t <= 0) {
                return <div key={i} style={{ height: 26 }} />;
              }
              return (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    opacity: t,
                    transform: `translateX(${(1 - t) * 18}px)`,
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONTS.mono,
                      fontSize: 18,
                      color: AI_COLORS.textTertiary,
                    }}
                  >
                    &gt; {line.prefix}
                  </span>
                  <span
                    style={{
                      fontFamily: FONTS.mono,
                      fontSize: 19,
                      fontWeight: line.highlight ? 700 : 500,
                      color: line.highlight ? AI_COLORS.accentBright : AI_COLORS.textPrimary,
                    }}
                  >
                    {line.pair}
                  </span>
                  <span
                    style={{
                      marginLeft: "auto",
                      fontFamily: FONTS.mono,
                      fontSize: 18,
                      color: line.highlight ? AI_COLORS.accent : AI_COLORS.textTertiary,
                    }}
                  >
                    &mdash; {line.tail}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: 170,
        }}
      >
        <AiCaption
          text="Monitoring the market, looking for potential setups — illustrative data"
          variant="tag"
          revealStartFrame={26}
          maxWidth={860}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
