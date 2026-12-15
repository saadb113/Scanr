import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { COLORS, COPY, SPACING, VIDEO } from "../theme";
import { GridBackground } from "../components/GridBackground";
import { TerminalWindow } from "../components/TerminalWindow";
import { ScannerTable } from "../components/ScannerTable";
import { Caption } from "../components/Caption";
import { SCANNER_ROWS } from "../data/mockData";

/**
 * Scene 2 — Scanner (3–9s)
 * Rows animate into a scanner table inside a TerminalWindow; the fourth row
 * (AVAX/USDT, flagged `highlighted: true` in `mockData.ts`) gets called out
 * as "the candidate". Swap `SCANNER_ROWS` to change coins/values.
 */
export const Scene2Scanner: React.FC = () => {
  const frame = useCurrentFrame();
  const windowWidth = VIDEO.width - SPACING.xl * 2;

  const windowEntrance = interpolate(frame, [0, 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const windowScale = interpolate(windowEntrance, [0, 1], [0.94, 1]);

  return (
    <AbsoluteFill style={{ background: COLORS.canvas }}>
      <GridBackground opacity={0.4} />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          paddingTop: 120,
        }}
      >
        <div
          style={{
            opacity: windowEntrance,
            transform: `scale(${windowScale})`,
          }}
        >
          <TerminalWindow title="scanr — live scanner" width={windowWidth} live>
            <ScannerTable
              rows={SCANNER_ROWS}
              width={windowWidth}
              revealStartFrame={14}
              staggerFrames={7}
              highlightStartFrame={110}
            />
          </TerminalWindow>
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
          text={COPY.scannerCaption}
          variant="tag"
          revealStartFrame={30}
          exitAtFrame={178}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
