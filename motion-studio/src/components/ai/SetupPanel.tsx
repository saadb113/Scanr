import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { AI_COLORS, FONTS, RADIUS, SPACING } from "../../theme-trading";
import type { SetupField } from "../../data/tradingData";

/**
 * SetupPanel
 * ===========
 * The trade-setup fields (Entry / Stop Loss / Take Profit / Position Size /
 * Risk Level), revealed one at a time with a slide + flash highlight so
 * each field "lands" separately. The Risk Level field spans the full width
 * and shows a small gauge bar. Illustrative UI — never a real result.
 */
export const SetupPanel: React.FC<{
  fields: SetupField[];
  width: number;
  revealStartFrame?: number;
  staggerFrames?: number;
}> = ({ fields, width, revealStartFrame = 0, staggerFrames = 17 }) => {
  return (
    <div
      style={{
        width,
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: SPACING.sm,
      }}
    >
      {fields.map((field, i) => {
        const start = revealStartFrame + i * staggerFrames;
        const fullWidth = field.tone === "risk";
        return (
          <div key={field.label} style={fullWidth ? { gridColumn: "1 / -1" } : undefined}>
            <SetupFieldCell
              field={field}
              start={start}
              fullWidth={fullWidth}
              tone={toneColor(field.tone)}
            />
          </div>
        );
      })}
    </div>
  );
};

const toneColor = (tone: SetupField["tone"]): string => {
  switch (tone) {
    case "entry":
      return AI_COLORS.accent;
    case "stop":
      return AI_COLORS.bear;
    case "target":
      return AI_COLORS.bull;
    case "size":
      return AI_COLORS.cyan;
    default:
      return AI_COLORS.accentBright;
  }
};

const SetupFieldCell: React.FC<{
  field: SetupField;
  start: number;
  tone: string;
  fullWidth: boolean;
}> = ({ field, start, tone, fullWidth }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = interpolate(frame, [start, start + 15], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const pop = spring({
    frame: frame - start,
    fps,
    config: { damping: 20, mass: 0.5, stiffness: 160 },
  });
  const translateY = interpolate(entrance, [0, 1], [26, 0]);
  const flash = interpolate(frame, [start + 5, start + 15], [0.2, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const gaugeProgress = interpolate(frame, [start + 8, start + 26], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <div
      style={{
        opacity: entrance,
        transform: `translateY(${translateY}px) scale(${0.97 + pop * 0.03})`,
        background: AI_COLORS.elevated,
        border: `1px solid ${AI_COLORS.border}`,
        borderRadius: RADIUS.md,
        padding: `${SPACING.sm + (fullWidth ? 8 : 2)}px ${SPACING.md}px`,
        position: "relative",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: 4,
          background: tone,
          boxShadow: `0 0 12px ${tone}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: tone,
          opacity: flash,
          pointerEvents: "none",
        }}
      />
      <div
        style={{
          fontFamily: FONTS.ui,
          fontSize: 16,
          fontWeight: 700,
          color: AI_COLORS.textTertiary,
          textTransform: "uppercase",
          letterSpacing: 0.6,
        }}
      >
        {field.label}
      </div>
      <div
        style={{
          fontFamily: FONTS.mono,
          fontSize: 34,
          fontWeight: 500,
          color: AI_COLORS.textPrimary,
          fontVariantNumeric: "tabular-nums",
          marginTop: 4,
        }}
      >
        {field.value}
      </div>
      <div
        style={{
          fontFamily: FONTS.ui,
          fontSize: 15,
          color: AI_COLORS.textTertiary,
          marginTop: 4,
        }}
      >
        {field.hint}
      </div>
      {fullWidth ? (
        <div
          style={{
            marginTop: 10,
            width: 300,
            height: 6,
            borderRadius: 3,
            background: "rgba(255,255,255,0.08)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${gaugeProgress * 28}%`,
              height: "100%",
              background: tone,
              borderRadius: 3,
              boxShadow: `0 0 10px ${tone}`,
            }}
          />
        </div>
      ) : null}
    </div>
  );
};
