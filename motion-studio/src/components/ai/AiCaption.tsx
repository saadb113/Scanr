import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { AI_COLORS, FONTS } from "../../theme-trading";

/**
 * AiCaption
 * ==========
 * On-screen text for this video (fade + slide-up, optional exit, optional
 * accent-colored substring). Same contract as the studio's shared `Caption`
 * but wired to this video's electric-blue palette.
 */
export const AiCaption: React.FC<{
  text: string;
  revealStartFrame?: number;
  exitAtFrame?: number;
  variant?: "headline" | "body" | "tag";
  align?: "center" | "left";
  accentText?: string;
  accentColor?: string;
  maxWidth?: number;
}> = ({
  text,
  revealStartFrame = 0,
  exitAtFrame,
  variant = "body",
  align = "center",
  accentText,
  accentColor = AI_COLORS.accent,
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
  const translateY = interpolate(entrance, [0, 1], [26, 0]);

  const sizeByVariant = {
    headline: { fontSize: 64, fontFamily: FONTS.display, fontWeight: 600, lineHeight: 1.16 },
    body: { fontSize: 34, fontFamily: FONTS.ui, fontWeight: 500, lineHeight: 1.35 },
    tag: { fontSize: 22, fontFamily: FONTS.ui, fontWeight: 600, lineHeight: 1.3 },
  }[variant];

  let content: React.ReactNode = text;
  if (accentText) {
    const idx = text.indexOf(accentText);
    if (idx !== -1) {
      content = (
        <>
          {text.slice(0, idx)}
          <span style={{ color: accentColor }}>{accentText}</span>
          {text.slice(idx + accentText.length)}
        </>
      );
    }
  }

  return (
    <div
      style={{
        opacity,
        transform: `translateY(${translateY}px)`,
        maxWidth,
        textAlign: align,
        color: AI_COLORS.textPrimary,
        margin: align === "center" ? "0 auto" : undefined,
        ...sizeByVariant,
      }}
    >
      {content}
    </div>
  );
};
