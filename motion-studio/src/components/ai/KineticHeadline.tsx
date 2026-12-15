import React from "react";
import { spring, useCurrentFrame, useVideoConfig } from "remotion";
import { AI_COLORS, FONTS } from "../../theme-trading";

/**
 * KineticHeadline
 * ================
 * Word-by-word headline reveal: each word springs up + fades in with a
 * short blur-to-sharp filter, a beat apart. Optionally highlights one or
 * more words in the electric-blue accent with a soft glow.
 */
const isAccent = (word: string, accents: string[]): boolean => {
  const bare = word.replace(/[^A-Za-z0-9']/g, "").toUpperCase();
  return accents.some((a) => a.toUpperCase() === bare);
};

export const KineticHeadline: React.FC<{
  text: string;
  revealStartFrame?: number;
  staggerFrames?: number;
  accentWords?: string[];
  accentColor?: string;
  fontSize?: number;
  lineHeight?: number;
  maxWidth?: number;
  align?: "center" | "left";
  glow?: boolean;
}> = ({
  text,
  revealStartFrame = 0,
  staggerFrames = 5,
  accentWords = [],
  accentColor = AI_COLORS.accent,
  fontSize = 92,
  lineHeight = 1.12,
  maxWidth,
  align = "center",
  glow = true,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const words = text.split(/\s+/);
  let globalIndex = 0;

  const accumulator: React.ReactNode[] = [];
  words.forEach((word) => {
    const start = revealStartFrame + globalIndex * staggerFrames;
    globalIndex += 1;

    const t = spring({
      frame: frame - start,
      fps,
      config: { damping: 16, mass: 0.7, stiffness: 130 },
    });
    const opacity = Math.max(0, Math.min(1, t));
    const translateY = (1 - opacity) * 42;
    const blur = (1 - opacity) * 7;
    const accent = isAccent(word, accentWords);

    accumulator.push(
      <span
        key={`${word}-${start}`}
        style={{
          display: "inline-block",
          opacity,
          transform: `translateY(${translateY}px)`,
          filter: blur > 0.4 ? `blur(${blur}px)` : undefined,
          color: accent ? accentColor : AI_COLORS.textPrimary,
          textShadow: accent && glow ? `0 0 32px ${accentColor}66` : undefined,
          marginRight: "0.24em",
          whiteSpace: "pre-wrap",
        }}
      >
        {word}
      </span>,
    );
  });

  return (
    <div
      style={{
        fontFamily: FONTS.display,
        fontWeight: 700,
        fontSize,
        lineHeight,
        letterSpacing: 0.5,
        maxWidth,
        textAlign: align,
        margin: align === "center" ? "0 auto" : undefined,
      }}
    >
      {accumulator}
    </div>
  );
};
