import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { COLORS, COPY, SPACING, VIDEO } from "../theme";
import { GridBackground } from "../components/GridBackground";
import { CandlestickChart } from "../components/CandlestickChart";
import { TradeSetupCard } from "../components/TradeSetupCard";
import { Caption } from "../components/Caption";
import { CANDLES, TRADE_SETUP } from "../data/mockData";

/**
 * Scene 3 — Analysis (9–17s)
 * A camera-style zoom from the full chart into the setup card, which then
 * animates its direction / entry / stop-loss / take-profit / risk fields in.
 * Swap `TRADE_SETUP` and `CANDLES` in `mockData.ts` to change the example.
 */
export const Scene3Analysis: React.FC = () => {
  const frame = useCurrentFrame();
  const cardWidth = VIDEO.width - SPACING.xl * 2;

  // Camera zoom: start slightly zoomed out on the chart, push in toward the
  // setup card as it's revealed.
  const zoom = interpolate(frame, [0, 70], [1, 1.08], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const panY = interpolate(frame, [0, 70], [0, -40], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const chartOpacity = interpolate(frame, [0, 20, 60, 90], [0, 0.9, 0.5, 0.22], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const cardEntrance = interpolate(frame, [40, 64], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const cardTranslate = interpolate(cardEntrance, [0, 1], [60, 0]);

  return (
    <AbsoluteFill style={{ background: COLORS.canvas }}>
      <GridBackground opacity={0.4} />

      <AbsoluteFill
        style={{
          transform: `scale(${zoom}) translateY(${panY}px)`,
          alignItems: "center",
          justifyContent: "flex-start",
          paddingTop: 200,
        }}
      >
        <div style={{ opacity: chartOpacity }}>
          <CandlestickChart
            candles={CANDLES}
            width={VIDEO.width - SPACING.lg * 2}
            height={420}
            revealStartFrame={0}
            perCandleFrames={3}
          />
        </div>
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          paddingTop: 160,
        }}
      >
        <div
          style={{
            opacity: cardEntrance,
            transform: `translateY(${cardTranslate}px)`,
          }}
        >
          <TradeSetupCard
            setup={TRADE_SETUP}
            width={cardWidth}
            revealStartFrame={50}
          />
        </div>
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: SPACING.xxl,
        }}
      >
        <Caption
          text={COPY.analysisCaption}
          variant="tag"
          revealStartFrame={56}
          exitAtFrame={238}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
