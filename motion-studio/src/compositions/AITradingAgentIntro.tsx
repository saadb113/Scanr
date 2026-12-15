import React from "react";
import { AbsoluteFill } from "remotion";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import {
  AI_COLORS,
  AI_TRANSITION_FRAMES,
  aiSceneSequenceDuration,
} from "../theme-trading";
import { SceneHook } from "../scenes/ai/SceneHook";
import { SceneScanner } from "../scenes/ai/SceneScanner";
import { SceneTerminal } from "../scenes/ai/SceneTerminal";
import { SceneVersus } from "../scenes/ai/SceneVersus";
import { SceneBrand } from "../scenes/ai/SceneBrand";

/**
 * AITradingAgentIntro
 * ====================
 * Video 02 for saadbuilds: hook → scanner → agent terminal → human vs AI →
 * brand reveal. Five scenes, 900 frames (30s), joined by short cross-fades.
 * Scene timings live in `theme-trading.ts`; edit copy there too.
 */
export const AITradingAgentIntro: React.FC = () => {
  return (
    <AbsoluteFill style={{ background: AI_COLORS.canvas }}>
      <TransitionSeries>
        <TransitionSeries.Sequence
          durationInFrames={aiSceneSequenceDuration("hook")}
        >
          <SceneHook />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: AI_TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={aiSceneSequenceDuration("scanner")}
        >
          <SceneScanner />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: AI_TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={aiSceneSequenceDuration("terminal")}
        >
          <SceneTerminal />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: AI_TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={aiSceneSequenceDuration("versus")}
        >
          <SceneVersus />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: AI_TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={aiSceneSequenceDuration("brand")}
        >
          <SceneBrand />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
