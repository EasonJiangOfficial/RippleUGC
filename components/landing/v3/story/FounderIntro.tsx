"use client";

import { Marquee } from "./Marquee";
import { StillPlaceholder } from "./StillPlaceholder";

/** Shot 21. COPY IS FINAL — verbatim, typos included. */
export const FOUNDER_LINE =
  "Yo Im Eason, I'm a UGC creator whos done UGC for 4 months, made of $20k with it, got over 15 million views, but to get there was hella hard.";

/** The bits of the line that get emphasis. Split OUT of the constant, never retyped. */
const HIGHLIGHTS = ["4 months", "$20k", "15 million views"];

/** Cut `text` into plain/emphasised segments. Concatenating them re-forms `text` exactly. */
function segments(text: string, terms: string[]): { t: string; hot: boolean }[] {
  let parts: { t: string; hot: boolean }[] = [{ t: text, hot: false }];
  for (const term of terms) {
    const next: typeof parts = [];
    for (const p of parts) {
      if (p.hot) {
        next.push(p);
        continue;
      }
      const i = p.t.indexOf(term);
      if (i < 0) {
        next.push(p);
        continue;
      }
      if (i > 0) next.push({ t: p.t.slice(0, i), hot: false });
      next.push({ t: term, hot: true });
      const rest = p.t.slice(i + term.length);
      if (rest) next.push({ t: rest, hot: false });
    }
    parts = next;
  }
  return parts;
}

/** 12 slots for the owner's viral stills, dealt into 3 sliding columns. */
const COLUMNS = [
  [1, 2, 3, 4],
  [5, 6, 7, 8],
  [9, 10, 11, 12],
];

/**
 * Shot 21 — founder intro. Sliding rows of Eason's viral UGC stills on the
 * LEFT half, the intro copy on the right.
 */
export function FounderIntro({ className = "" }: { className?: string }) {
  return (
    <section
      className={[
        "relative flex min-h-screen w-full items-center overflow-hidden bg-white px-6 py-20 text-neutral-900 md:px-12",
        className,
      ].join(" ")}
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-12 md:flex-row md:gap-16">
        {/* LEFT — sliding rows of viral stills */}
        <div className="relative w-full md:w-1/2">
          <div className="flex h-[360px] gap-3 md:h-[560px]">
            {COLUMNS.map((col, ci) => (
              <Marquee
                key={ci}
                axis="y"
                speed={26 + ci * 7}
                reverse={ci % 2 === 1}
                className="h-full flex-1"
              >
                {col.map((n) => (
                  <StillPlaceholder
                    key={n}
                    label={`viral still ${n}`}
                    className="mb-3 aspect-[9/16] w-full shrink-0"
                  />
                ))}
              </Marquee>
            ))}
          </div>
          {/* soft top/bottom fade so the loop has no hard edge */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(to bottom, #fff 0%, rgba(255,255,255,0) 14%, rgba(255,255,255,0) 86%, #fff 100%)",
            }}
          />
        </div>

        {/* RIGHT — the intro */}
        <div className="w-full md:w-1/2">
          <p className="mb-5 font-mono text-[11px] uppercase tracking-[0.28em] text-neutral-400">
            the guy who built it
          </p>
          <p className="text-2xl font-semibold leading-snug tracking-tight md:text-4xl md:leading-[1.2]">
            {segments(FOUNDER_LINE, HIGHLIGHTS).map((s, i) =>
              s.hot ? (
                <span key={i} className="bg-neutral-900 px-1.5 text-white">
                  {s.t}
                </span>
              ) : (
                <span key={i}>{s.t}</span>
              )
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
