import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { COLORS, FONTS } from "../theme";

/**
 * Caption
 * ========
 * Reusable on-screen text: scene headlines, scanner/analysis captions, and
 * the final CTA all go through this component so copy, size and position
 * stay consistent. Text fades + slides up on entry and (optionally) fades
 * out before `exitAtFrame`.
 *
 * Built to double as a subtitle/voiceover-caption primitive for a future
 * version: pass short per-line text and tight `revealStartFrame`s per
 * instance to drive word-synced captions later without changing the
 * component.
 */
export const Caption: React.FC<{
  text: string;
  revealStartFrame?: number;
  exitAtFrame?: number;
  variant?: "headline" | "body" | "tag";
  align?: "center" | "left";
  accentText?: string; // substring to render in the accent color
  maxWidth?: number;
}> = ({
  text,
  revealStartFrame = 0,
  exitAtFrame,
  variant = "body",
  align = "center",
  accentText,
  maxWidth = 900,
}) => {
  const frame = useCurrentFrame();

  const entrance = interpolate(
    frame,
    [revealStartFrame, revealStartFrame + 20],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const exit =
    exitAtFrame !== undefined
      ? interpolate(frame, [exitAtFrame - 15, exitAtFrame], [1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : 1;

  const opacity = entrance * exit;
  const translateY = interpolate(entrance, [0, 1], [28, 0]);

  const sizeByVariant = {
    headline: { fontSize: 58, fontFamily: FONTS.display, fontWeight: 600, lineHeight: 1.18 },
    body: { fontSize: 34, fontFamily: FONTS.ui, fontWeight: 500, lineHeight: 1.35 },
    tag: { fontSize: 22, fontFamily: FONTS.ui, fontWeight: 600, lineHeight: 1.3 },
  }[variant];

  const content = accentText
    ? renderWithAccent(text, accentText)
    : text;

  return (
    <div
      style={{
        opacity,
        transform: `translateY(${translateY}px)`,
        maxWidth,
        textAlign: align,
        color: COLORS.textPrimary,
        margin: align === "center" ? "0 auto" : undefined,
        ...sizeByVariant,
      }}
    >
      {content}
    </div>
  );
};

const renderWithAccent = (text: string, accentText: string): React.ReactNode => {
  const idx = text.indexOf(accentText);
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span style={{ color: COLORS.accent }}>{accentText}</span>
      {text.slice(idx + accentText.length)}
    </>
  );
};
