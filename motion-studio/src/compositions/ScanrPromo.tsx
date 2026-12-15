import React from "react";
import { AbsoluteFill } from "remotion";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { COLORS, TRANSITION_FRAMES, sceneSequenceDuration } from "../theme";
import { Scene1Hook } from "../scenes/Scene1Hook";
import { Scene2Scanner } from "../scenes/Scene2Scanner";
import { Scene3Analysis } from "../scenes/Scene3Analysis";
import { Scene4BrandReveal } from "../scenes/Scene4BrandReveal";

/**
 * ScanrPromo
 * ===========
 * The first video: hook → scanner → analysis → brand reveal, joined by
 * short cross-fades (`@remotion/transitions`). Scene order, content and
 * per-scene duration all come from `theme.ts` / `src/scenes/*` — this file
 * just lays them out back-to-back with a transition between each pair.
 *
 * To reorder, add, or remove a scene: edit the `<TransitionSeries.Sequence>`
 * list below and `SCENE_DURATION` in `theme.ts`.
 */
export const ScanrPromo: React.FC = () => {
  return (
    <AbsoluteFill style={{ background: COLORS.canvas }}>
      <TransitionSeries>
        <TransitionSeries.Sequence
          durationInFrames={sceneSequenceDuration("hook")}
        >
          <Scene1Hook />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={sceneSequenceDuration("scanner")}
        >
          <Scene2Scanner />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={sceneSequenceDuration("analysis")}
        >
          <Scene3Analysis />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition
          presentation={fade()}
          timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })}
        />

        <TransitionSeries.Sequence
          durationInFrames={sceneSequenceDuration("brand")}
        >
          <Scene4BrandReveal />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
