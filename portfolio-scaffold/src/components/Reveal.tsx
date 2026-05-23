/**
 * Reveal — a scroll-in entrance wrapper built on Framer Motion.
 *
 * Wrap any block of content to bring it into view as the page scrolls. The
 * entrance combines an opacity fade, a directional slide, an optional subtle
 * scale and an optional blur-clear — the layered motion that separates a
 * polished page from a generic one. All timing is driven by the `tokens.css`
 * motion variables so the skill tunes the whole page's feel from one place.
 *
 * Two ways to use it:
 *
 *  1. Standalone — `<Reveal>...</Reveal>` animates the block on its own.
 *  2. Staggered group — wrap several items in `<Reveal.Group>` and make each
 *     child a `<Reveal.Item>`; the group orchestrates a waterfall cascade so
 *     grids and lists reveal sequentially instead of all at once.
 *
 * SKILL CONTRACT: stable props. The skill may tune `direction` / `delay` /
 * `distance` / `blur` / `scale` per design direction but should not edit this
 * file. Reduced-motion is always honored — content renders instantly with no
 * transform when the user opts out.
 */
import { type CSSProperties, type ReactNode } from "react";
import { motion, useReducedMotion, type Variants } from "framer-motion";

type Direction = "up" | "down" | "left" | "right" | "none";

/**
 * Astro maps the `class` attribute onto a React island at runtime, but the
 * TS prop type only knows `className`. These mixins accept both so the same
 * component reads naturally from `.astro` markup (`class=`) and `.tsx`
 * (`className=`). Resolve with `cx()` before passing to Framer Motion.
 */
interface ClassNameProp {
  /** React-style class name. */
  className?: string;
  /** Astro-style class name — Astro forwards this onto React islands. */
  class?: string;
}

/** Pick whichever class prop was supplied (Astro `class` or React `className`). */
function cx(p: ClassNameProp): string | undefined {
  return p.className ?? p.class;
}

interface RevealProps extends ClassNameProp {
  children: ReactNode;
  /** Slide-in direction. */
  direction?: Direction;
  /** Seconds of entrance delay (use for hand-tuned sequencing). */
  delay?: number;
  /** Travel distance in px. Defaults to the `--reveal-distance` token. */
  distance?: number;
  /** Add a gentle scale-up from this start value (e.g. 0.96). 1 disables it. */
  scale?: number;
  /** Add a blur-clear entrance (px of starting blur). 0 disables it. */
  blur?: number;
  /** Render as a different element (default `div`). */
  as?: "div" | "li" | "figure" | "section";
}

/** Read a numeric CSS custom property, falling back when unavailable (SSR). */
function readToken(name: string, fallback: number): number {
  if (typeof window === "undefined") return fallback;
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function offsetFor(direction: Direction, distance: number): {
  x: number;
  y: number;
} {
  switch (direction) {
    case "up":
      return { x: 0, y: distance };
    case "down":
      return { x: 0, y: -distance };
    case "left":
      return { x: distance, y: 0 };
    case "right":
      return { x: -distance, y: 0 };
    default:
      return { x: 0, y: 0 };
  }
}

const EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

/**
 * Standalone scroll-reveal. Animates when it scrolls into view, once.
 */
export default function Reveal(props: RevealProps) {
  const {
    children,
    direction = "up",
    delay = 0,
    distance,
    scale = 1,
    blur = 0,
    as = "div",
  } = props;
  const className = cx(props);
  const reduceMotion = useReducedMotion();
  const travel = distance ?? readToken("--reveal-distance", 28);
  const duration = readToken("--reveal-duration", 0.7);
  const offset = offsetFor(direction, travel);
  const MotionTag = motion[as];

  if (reduceMotion) {
    const Tag = as;
    return <Tag className={className}>{children}</Tag>;
  }

  return (
    <MotionTag
      className={className}
      initial={{
        opacity: 0,
        ...offset,
        scale: scale === 1 ? undefined : scale,
        filter: blur > 0 ? `blur(${blur}px)` : undefined,
      }}
      whileInView={{
        opacity: 1,
        x: 0,
        y: 0,
        scale: scale === 1 ? undefined : 1,
        filter: blur > 0 ? "blur(0px)" : undefined,
      }}
      viewport={{ once: true, margin: "-72px" }}
      transition={{ duration, delay, ease: EASE }}
    >
      {children}
    </MotionTag>
  );
}

interface GroupProps extends ClassNameProp {
  children: ReactNode;
  /** Seconds between each child's entrance. */
  stagger?: number;
  /** Seconds before the first child enters. */
  delay?: number;
  as?: "div" | "ul" | "section";
  /**
   * Inline CSS forwarded onto the rendered element. Use this for layout
   * properties that can't be expressed via Tailwind utility classes — most
   * commonly an `auto-fit` grid recipe whose `minmax(...)` upper bound
   * doesn't exist as a Tailwind class. The scaffold's `ExampleUGC.astro`
   * relies on this to lock the example-UGC grid to its always-capped
   * 320px-per-track layout; if the prop weren't forwarded the inline grid
   * style would silently drop on the floor and the section would fall
   * back to the single-column default (the exact live bug this fixes).
   */
  style?: CSSProperties;
}

const groupVariants = (stagger: number, delay: number): Variants => ({
  hidden: {},
  show: {
    transition: { staggerChildren: stagger, delayChildren: delay },
  },
});

/**
 * Reveal.Group — a parent that orchestrates a staggered cascade for its
 * `Reveal.Item` children. Use for grids and lists so cards reveal in a
 * waterfall rather than snapping in together.
 */
function Group(props: GroupProps) {
  const { children, stagger = 0.08, delay = 0, as = "div", style } = props;
  const className = cx(props);
  const reduceMotion = useReducedMotion();
  const MotionTag = motion[as];

  if (reduceMotion) {
    const Tag = as;
    return (
      <Tag className={className} style={style}>
        {children}
      </Tag>
    );
  }

  return (
    <MotionTag
      className={className}
      style={style}
      variants={groupVariants(stagger, delay)}
      initial="hidden"
      whileInView="show"
      viewport={{ once: true, margin: "-72px" }}
    >
      {children}
    </MotionTag>
  );
}

interface ItemProps extends ClassNameProp {
  children: ReactNode;
  direction?: Direction;
  distance?: number;
  scale?: number;
  blur?: number;
  as?: "div" | "li" | "figure";
}

const itemVariants = (
  offset: { x: number; y: number },
  scale: number,
  blur: number,
  duration: number,
): Variants => ({
  hidden: {
    opacity: 0,
    ...offset,
    scale: scale === 1 ? undefined : scale,
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
  },
  show: {
    opacity: 1,
    x: 0,
    y: 0,
    scale: scale === 1 ? undefined : 1,
    filter: blur > 0 ? "blur(0px)" : undefined,
    transition: { duration, ease: EASE },
  },
});

/**
 * Reveal.Item — a single cascade member. Must be a descendant of a
 * `Reveal.Group`; it inherits the group's stagger timing.
 */
function Item(props: ItemProps) {
  const {
    children,
    direction = "up",
    distance,
    scale = 1,
    blur = 0,
    as = "div",
  } = props;
  const className = cx(props);
  const reduceMotion = useReducedMotion();
  const travel = distance ?? readToken("--reveal-distance", 28);
  const duration = readToken("--reveal-duration", 0.7);
  const MotionTag = motion[as];

  if (reduceMotion) {
    const Tag = as;
    return <Tag className={className}>{children}</Tag>;
  }

  return (
    <MotionTag
      className={className}
      variants={itemVariants(
        offsetFor(direction, travel),
        scale,
        blur,
        duration,
      )}
    >
      {children}
    </MotionTag>
  );
}

Reveal.Group = Group;
Reveal.Item = Item;
