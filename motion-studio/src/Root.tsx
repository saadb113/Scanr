import React from "react";
import { Composition } from "remotion";
import { ScanrPromo } from "./compositions/ScanrPromo";
import { AITradingAgentIntro } from "./compositions/AITradingAgentIntro";
import { TOTAL_DURATION_IN_FRAMES, VIDEO } from "./theme";
import { AI_TOTAL } from "./theme-trading";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="ScanrPromo"
        component={ScanrPromo}
        durationInFrames={TOTAL_DURATION_IN_FRAMES}
        fps={VIDEO.fps}
        width={VIDEO.width}
        height={VIDEO.height}
      />
      <Composition
        id="AITradingAgentIntro"
        component={AITradingAgentIntro}
        durationInFrames={AI_TOTAL}
        fps={VIDEO.fps}
        width={VIDEO.width}
        height={VIDEO.height}
      />
    </>
  );
};
