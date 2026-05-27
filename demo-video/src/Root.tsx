import React from "react";
import { Composition } from "remotion";
import { RippleUGCDemo } from "./Composition";
import { TOTAL_FRAMES, FPS, VIDEO_WIDTH, VIDEO_HEIGHT } from "./theme";
// Import fonts module so Google Fonts are loaded for the whole video
import "./fonts";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="RippleDemo"
      component={RippleUGCDemo}
      durationInFrames={TOTAL_FRAMES}
      fps={FPS}
      width={VIDEO_WIDTH}
      height={VIDEO_HEIGHT}
    />
  );
};
