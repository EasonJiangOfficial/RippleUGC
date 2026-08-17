"use client";

/**
 * S2 - THE GRIND. The only marquee on the page: a giant Syne outline strip
 * of the raw week of a UGC creator, drifting horizontally and reversing
 * with scroll velocity (useScroll + useVelocity, never a scroll listener).
 * "film" is the one solid word: it is the only part of the list RippleUGC
 * leaves with the creator, which the static line below spells out.
 */

import { useEffect, useRef, useState } from "react";
import {
  motion,
  useAnimationFrame,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  useVelocity,
} from "framer-motion";

const WORDS = [
  "film",
  "edit",
  "caption",
  "schedule",
  "post",
  "warm up",
  "reply",
  "track",
  "invoice",
  "repeat",
];

const COPIES = 3;

function wrap(min: number, max: number, v: number): number {
  const range = max - min;
  return ((((v - min) % range) + range) % range) + min;
}

/**
 * The one solid word. In the kinetic strip its letters ride a slow, small
 * y-wave, like the word floats on the current the rest of the list is
 * dragged along by: "film" is the only item that stays the creator's.
 */
function FilmWord({ wave }: { wave: boolean }) {
  if (!wave) return <span className="text-[#4AE8C8]">film</span>;
  return (
    <span className="text-[#4AE8C8]">
      <span className="sr-only">film</span>
      {Array.from("film").map((ch, i) => (
        <motion.span
          key={i}
          aria-hidden="true"
          className="inline-block"
          animate={{ y: ["0%", "-6%", "0%"] }}
          transition={{
            duration: 3.4,
            repeat: Infinity,
            ease: "easeInOut",
            delay: i * 0.26,
          }}
        >
          {ch}
        </motion.span>
      ))}
    </span>
  );
}

function MarqueeRow({ wave = false }: { wave?: boolean }) {
  return (
    <span className="inline-block whitespace-nowrap pr-6">
      {WORDS.map((word) => (
        <span key={word} className="inline-block">
          {word === "film" ? (
            <FilmWord wave={wave} />
          ) : (
            <span className="text-transparent [-webkit-text-stroke:1.5px_rgba(238,242,247,0.34)]">
              {word}
            </span>
          )}
          <span aria-hidden="true" className="mx-5 text-[color-mix(in_srgb,var(--loud-text)_15%,transparent)] md:mx-8">
            &middot;
          </span>
        </span>
      ))}
    </span>
  );
}

function KineticStrip() {
  const baseX = useMotionValue(0);
  const { scrollY } = useScroll();
  const scrollVelocity = useVelocity(scrollY);
  const smoothVelocity = useSpring(scrollVelocity, {
    damping: 50,
    stiffness: 400,
  });
  const velocityFactor = useTransform(smoothVelocity, [0, 1200], [0, 4], {
    clamp: false,
  });
  const direction = useRef(-1);

  useAnimationFrame((_, delta) => {
    const vf = velocityFactor.get();
    if (vf < 0) direction.current = 1;
    else if (vf > 0) direction.current = -1;

    let moveBy = direction.current * 1.6 * (delta / 1000);
    moveBy += moveBy * Math.abs(vf);
    baseX.set(baseX.get() + moveBy);
  });

  const x = useTransform(baseX, (v) => `${wrap(-100 / COPIES, 0, v)}%`);

  return (
    <motion.div style={{ x }} className="flex w-max items-baseline">
      {Array.from({ length: COPIES }, (_, i) => (
        <MarqueeRow key={i} wave />
      ))}
    </motion.div>
  );
}

export function GrindMarquee() {
  const prefersReduced = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const still = mounted && prefersReduced;

  return (
    <section className="overflow-hidden py-24 md:py-36" aria-label="The weekly grind of a UGC creator">
      <div className="fable-display select-none text-[clamp(4rem,9vw,8.5rem)] font-extrabold leading-none tracking-tight">
        {still ? (
          <div className="overflow-hidden">
            <MarqueeRow />
          </div>
        ) : (
          <KineticStrip />
        )}
      </div>
      <div className="mx-auto mt-14 w-full max-w-[1400px] px-5 md:px-10">
        <p className="max-w-[52ch] text-lg leading-relaxed text-[#8A94A8] md:text-xl">
          That list is the job. RippleUGC keeps only the first word yours.
        </p>
      </div>
    </section>
  );
}
