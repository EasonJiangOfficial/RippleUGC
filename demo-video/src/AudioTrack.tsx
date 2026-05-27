import React from "react";
import { Audio, Sequence, staticFile } from "remotion";
import { FPS, SHOTS } from "./theme";

/**
 * Master audio track for the demo video.
 *
 * Composes:
 *   1. The primary music bed ("Hazy After Hours", 123 BPM, intro/build/drop/outro)
 *      mounted full-length, lightly ducked (volume 0.75) so SFX punch through.
 *   2. Per-shot SFX cues that fire at narrative beats. Times are derived from
 *      docs/DEMO_VIDEO/AUDIO_PLAN.md and snapped to the 30 fps grid.
 *
 * Remotion <Audio> + <Sequence> handle trimming: the audio starts at the
 * Sequence's `from` frame and plays for `durationInFrames` frames (or until
 * the audio file ends, whichever is sooner).
 */

const sfx = (name: string): string => staticFile(`audio/sfx/${name}`);

// ─── SFX cue events (frame, file, optional volume override) ──────────────
//
// Tuned to the SHOTS frame ranges in theme.ts. Each cue is a one-shot —
// short SFX (whoosh ~0.5 s, click ~0.2 s, impact ~1 s). We give them
// 30-frame durations as a max-bound; if the file is shorter, Remotion
// stops earlier.
const CUES: ReadonlyArray<{
  frame: number;
  file: string;
  volume?: number;
  durationFrames?: number;
}> = [
  // ── Shot 1: Cold open (0-119) ──
  // Reverse-cymbal pull-up climbing into the music drop
  { frame: SHOTS.shot1.start + 60, file: "reverse-cymbal-01.mp3", volume: 0.9, durationFrames: 60 },
  // Impact + sub-bass thump on the first downbeat
  { frame: SHOTS.shot1.start + 90, file: "impact-01-boom.mp3", volume: 0.95, durationFrames: 60 },
  { frame: SHOTS.shot1.start + 90, file: "sub-bass-thump-01.mp3", volume: 0.7, durationFrames: 45 },

  // ── Shot 2: Inspiration (120-359) ──
  // Whoosh on transition in
  { frame: SHOTS.shot2.start, file: "whoosh-02-medium.mp3", volume: 0.85, durationFrames: 30 },
  // Typing loop while the research-agent is typing — codex v2 fix #5:
  // Shot 2 now starts content at f120 with typing kicking off ~+12, so the
  // typing audio fires at +15 (was +60) to match the on-screen action.
  { frame: SHOTS.shot2.start + 15, file: "typing-loop-01.mp3", volume: 0.55, durationFrames: 90 },
  // Click as each citation card lands
  { frame: SHOTS.shot2.start + 150, file: "click-01-soft.mp3", volume: 0.75 },
  { frame: SHOTS.shot2.start + 170, file: "click-01-soft.mp3", volume: 0.75 },
  { frame: SHOTS.shot2.start + 190, file: "click-01-soft.mp3", volume: 0.75 },
  // Twinkle highlights the moment
  { frame: SHOTS.shot2.start + 210, file: "twinkle-01.mp3", volume: 0.6, durationFrames: 60 },

  // ── Shot 3: Schedule + warmup (360-599) ──
  { frame: SHOTS.shot3.start, file: "whoosh-01-short.mp3", volume: 0.8 },
  // Click for each schedule slot
  { frame: SHOTS.shot3.start + 30, file: "click-02-medium.mp3" },
  { frame: SHOTS.shot3.start + 90, file: "click-02-medium.mp3" },
  // Pad swell during the warmup countdown
  { frame: SHOTS.shot3.start + 120, file: "pad-swell-01.mp3", volume: 0.4, durationFrames: 120 },

  // ── Shot 4: Publish (600-869) ──
  { frame: SHOTS.shot4.start, file: "riser-01-short.mp3", volume: 0.85, durationFrames: 60 },
  // Three publish chimes — IG → TT → YT in sequence
  { frame: SHOTS.shot4.start + 90, file: "notification-02-post-live.mp3", volume: 0.85 },
  { frame: SHOTS.shot4.start + 130, file: "notification-02-post-live.mp3", volume: 0.85 },
  { frame: SHOTS.shot4.start + 170, file: "notification-02-post-live.mp3", volume: 0.85 },
  // Impact on the all-live moment
  { frame: SHOTS.shot4.start + 210, file: "impact-02-deep.mp3", volume: 0.85, durationFrames: 60 },

  // ── Shot 5: Earn (870-1199) ──
  { frame: SHOTS.shot5.start, file: "whoosh-03-long.mp3", volume: 0.75, durationFrames: 60 },
  // Cash register on earnings reveal
  { frame: SHOTS.shot5.start + 60, file: "cash-register-01.mp3", volume: 0.9 },
  // Synth stab on the chart climb
  { frame: SHOTS.shot5.start + 180, file: "synth-stab-01.mp3", volume: 0.7 },
  // Twinkle on the high-water mark
  { frame: SHOTS.shot5.start + 270, file: "twinkle-01.mp3", volume: 0.6, durationFrames: 60 },

  // ── Shot 6: Feedback + portfolio (1200-1589) ──
  { frame: SHOTS.shot6.start, file: "whoosh-02-medium.mp3", volume: 0.8 },
  // Discord notification chimes for incoming feedback messages
  { frame: SHOTS.shot6.start + 60, file: "notification-01-chime.mp3", volume: 0.8 },
  { frame: SHOTS.shot6.start + 120, file: "notification-01-chime.mp3", volume: 0.8 },
  { frame: SHOTS.shot6.start + 180, file: "notification-01-chime.mp3", volume: 0.8 },
  // Camera shutter for the portfolio screenshot moment
  { frame: SHOTS.shot6.start + 240, file: "camera-shutter-01.mp3", volume: 0.7 },
  // Riser into the portfolio reveal — codex v2 fix #5: portfolio now
  // reveals at shot6.start + 100 (was +220), so the riser fires at +5 to
  // build INTO the portfolio appearance rather than after it.
  { frame: SHOTS.shot6.start + 5, file: "riser-02-build4s.mp3", volume: 0.7, durationFrames: 120 },

  // ── Shot 7: Outro (1590-1739) ──
  { frame: SHOTS.shot7.start, file: "wub-stab-01.mp3", volume: 0.85 },
  { frame: SHOTS.shot7.start + 30, file: "impact-01-boom.mp3", volume: 0.85, durationFrames: 90 },
];

export const AudioTrack: React.FC = () => {
  return (
    <>
      {/* Music bed — full length, ducked so SFX cuts through */}
      <Audio src={staticFile("audio/music.mp3")} volume={0.75} />

      {/* SFX cues */}
      {CUES.map((cue, i) => (
        <Sequence
          key={`sfx-${i}-${cue.frame}-${cue.file}`}
          from={cue.frame}
          durationInFrames={cue.durationFrames ?? 30}
        >
          <Audio src={sfx(cue.file)} volume={cue.volume ?? 0.8} />
        </Sequence>
      ))}
    </>
  );
};
