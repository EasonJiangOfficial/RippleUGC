import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Shot1ColdOpen } from "./sections/Shot1ColdOpen";
import { Shot2Inspiration } from "./sections/Shot2Inspiration";
import { Shot3Schedule } from "./sections/Shot3Schedule";
import { Shot4Publish } from "./sections/Shot4Publish";
import { Shot5Earn } from "./sections/Shot5Earn";
import { Shot6Feedback } from "./sections/Shot6Feedback";
import { Shot7Outro } from "./sections/Shot7Outro";
import { SHOTS } from "./theme";
import { AudioTrack } from "./AudioTrack";

/**
 * Master RippleUGC demo composition.
 * Each shot uses `useCurrentFrame()` directly (the GLOBAL frame). The
 * sections position their animations using `SHOT_START` constants from
 * SHOOTING_PLAN.md, so they only render meaningful content within their
 * frame range. We mount each section conditionally to save render cycles.
 */
export const RippleUGCDemo: React.FC = () => {
  const frame = useCurrentFrame();
  const inShot = (start: number, end: number) => frame >= start && frame <= end;

  return (
    <AbsoluteFill style={{ background: "#000" }}>
      {inShot(SHOTS.shot1.start, SHOTS.shot1.end) && <Shot1ColdOpen />}
      {inShot(SHOTS.shot2.start, SHOTS.shot2.end) && <Shot2Inspiration />}
      {inShot(SHOTS.shot3.start, SHOTS.shot3.end) && <Shot3Schedule />}
      {inShot(SHOTS.shot4.start, SHOTS.shot4.end) && <Shot4Publish />}
      {inShot(SHOTS.shot5.start, SHOTS.shot5.end) && <Shot5Earn />}
      {inShot(SHOTS.shot6.start, SHOTS.shot6.end) && <Shot6Feedback />}
      {inShot(SHOTS.shot7.start, SHOTS.shot7.end) && <Shot7Outro />}

      {/* Audio bed + per-shot SFX cues. Mounted globally so audio doesn't
       *  restart when a shot unmounts mid-frame. */}
      <AudioTrack />
    </AbsoluteFill>
  );
};
