/**
 * THE INTERLUDES' SOURCE GUARDS — what the overlay is made of, and that the
 * owner's three paragraphs ship as he wrote them.
 *
 * Owner, 2026-09-04: *"a dark overlay that starts from the bottom going up
 * till the entire screen is kind of dark, with the paragraph in white text
 * over it… The overlay goes down like the wave, like water draining."*
 *
 * Source guards, not a render: the overlay is a `useScroll`-driven fixed
 * layer over a 1100svh track, and jsdom reports every element as 0x0. The
 * arithmetic is proved in `word-stack-motion.test.ts`; this file pins the
 * things a render would otherwise be the only witness to.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { landing as enLanding } from "../../../lib/i18n/en/landing";
import { landing as hiLanding } from "../../../lib/i18n/hi/landing";
import { landing as idLanding } from "../../../lib/i18n/id/landing";
import { landing as tlLanding } from "../../../lib/i18n/tl/landing";
import { landing as urLanding } from "../../../lib/i18n/ur/landing";

// Indexed by the keys this file composes, so the flat records are what is read.
const en: Record<string, string> = enLanding;
const hi: Record<string, string> = hiLanding;
const id: Record<string, string> = idLanding;
const tl: Record<string, string> = tlLanding;
const ur: Record<string, string> = urLanding;
import { WORD_STACK_INTERLUDES } from "../word-stack-motion";

const read = (f: string) => readFileSync(join(process.cwd(), "components/landing", f), "utf8");
const strip = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const overlay = strip(read("WordStackInterlude.tsx"));
const stack = strip(read("WordStack.tsx"));
const phone = strip(read("Phone3D.tsx"));

describe("the overlay", () => {
  it("is mounted by the word stack on its own raw track progress", () => {
    expect(stack).toContain('from "./WordStackInterlude"');
    expect(stack).toContain("<WordStackInterlude progress={scrollYProgress} />");
  });

  it("is a fixed layer on <body>, above the phone canvas and under the nav", () => {
    // The section isolates at z-0 and the phone is a fixed canvas at z-40 in
    // the root context, so the water can only cover the phone from <body>.
    expect(overlay).toContain("createPortal(");
    expect(overlay).toContain("document.body");
    expect(overlay).toMatch(/fixed inset-0 z-\[45\]/);
    expect(phone).toContain("fixed inset-0 z-40");
  });

  it("is the seabed's navy at 0.92, never a palette class, and the text is its white", () => {
    expect(overlay).toContain('"var(--loud)"');
    expect(overlay).toContain("WATER_ALPHA = 0.92");
    expect(overlay).toContain('"var(--loud-text)"');
    expect(overlay).not.toMatch(/bg-(?:slate|gray|zinc|neutral|blue|indigo)-\d/);
  });

  it("rises with the flood's own crest — imported, not copied — turned to run horizontally", () => {
    expect(overlay).toMatch(/import \{[^}]*floodEdgePath[^}]*\} from "\.\/word-stack-motion"/);
    expect(overlay).toMatch(/import \{[^}]*floodEdgeLine[^}]*\} from "\.\/word-stack-motion"/);
    expect(overlay).not.toContain("function floodEdgePath");
    expect(overlay).not.toContain("Math.sin(");
    // The same transpose the mobile flood uses: one geometry, two axes.
    expect(overlay).toContain('transform="matrix(0 1 1 0 0 0)"');
  });

  it("moves by transform and opacity only, spring-smoothed once", () => {
    expect(overlay.match(/useSpring\(/g)).toHaveLength(1);
    expect(overlay).not.toMatch(/\b(?:top|height|width)\s*:\s*use/);
    expect(overlay).not.toContain("animate=");
    expect(overlay).not.toContain("transition=");
  });

  it("holds the footage: the phone scrubs the plateaued timeline and withdraws its hit box", () => {
    expect(phone).toContain("t: videoTimeForTrack(track)");
    expect(phone).toContain("interactive: activeInterlude(track) < 0");
    expect(phone).not.toContain("videoTimeForProgress(contentProgress(");
  });

  it("gives a reduced-motion visitor the three paragraphs as static navy panels", () => {
    // The still branch: one panel per interlude, same ground, same keys.
    expect(stack).toContain("WORD_STACK_INTERLUDES.map(({ key }) =>");
    expect(stack).toContain('background: "var(--loud)"');
  });
});

describe("the three paragraphs are the owner's, verbatim", () => {
  /**
   * Owner, 2026-09-04 — his voice, every word, spelling and punctuation
   * kept. No em dashes (the copy guard would catch one; this pins the text).
   */
  const VERBATIM: Record<string, [string, string]> = {
    ideation: [
      "Ripple Ideation",
      "Wanna stop doomscrolling to find ideas? Ripple has a library of viral ugc formats, videos, and creators that refreshes everyday with auto generated scripts, making it easy to find viral videos in your ugc deal, niche, or test different formats.",
    ],
    editing: [
      "Ripple Auto Editing",
      "I know you’re lying on your bed editing videos and then it ends up taking you hours. That was literally me 4 months ago. You know you’re wasting hella time but you keep doing it. Say goodbye to that shi. Ripple has a network of editors that specialize in UGC. Just send them your clips, other resources, and a reference video and they’ll get it to you within 24 hours.",
    ],
    warmupPosting: [
      "Ripple Auto Warmup + Posting",
      "Can I kick you in the balls? Oh.. no? Well why are you letting UGC do that to you then. I know you’re spending hella time warming up and posting everyday. TikTok, instagram, YouTube, and now Facebook toooo? Why tf do I have to post brainrot to these boomers?? Anyways, Ripple is the first and only software that handles auto warmup and posting from phone farms for UGC with no effect on views unlike other platforms that use API.",
    ],
  };

  it("ships in English exactly as written, in the scroll order", () => {
    expect(WORD_STACK_INTERLUDES.map((i) => i.key)).toEqual(Object.keys(VERBATIM));
    for (const [key, [heading, body]] of Object.entries(VERBATIM)) {
      expect(en[`wordStack.interlude.${key}.heading`]).toBe(heading);
      expect(en[`wordStack.interlude.${key}.body`]).toBe(body);
      expect(body).not.toContain("—");
    }
  });

  it("has a translation in all four other locales, and none is the English", () => {
    for (const [name, cat] of Object.entries({ hi, id, tl, ur })) {
      for (const key of Object.keys(VERBATIM)) {
        for (const part of ["heading", "body"]) {
          const k = `wordStack.interlude.${key}.${part}`;
          expect(cat[k], `${name} ${k}`).toBeTruthy();
          if (part === "body") expect(cat[k], `${name} ${k}`).not.toBe(en[k]);
          expect(cat[k]).not.toContain("—");
        }
      }
    }
  });
});
