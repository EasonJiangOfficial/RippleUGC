import type { Metadata } from "next";
import Link from "next/link";
import { HeroCanvasLoader } from "@/components/fable/HeroCanvasLoader";

export const metadata: Metadata = {
  title: { absolute: "How Fable built this - RippleUGC" },
  description:
    "The concept, techniques and process behind the /fable landing page: a liquid-light world designed and engineered end to end by Claude Fable 5.",
};

/**
 * /fable/guide - the making-of page. Same world, calm water, one column.
 */
export default function FableGuidePage() {
  return (
    <div>
      <header className="relative h-[220px] overflow-hidden border-b border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)]">
        <HeroCanvasLoader calm className="absolute inset-0" />
        <div className="relative z-10 mx-auto flex h-full w-full max-w-[72ch] items-end px-5 pb-6">
          <Link
            href="/fable"
            className="fable-display text-[17px] font-bold tracking-tight text-[#EEF2F7]"
          >
            RippleUGC
          </Link>
        </div>
      </header>

      <article className="mx-auto w-full max-w-[72ch] px-5 py-16 md:py-24">
        <h1 className="fable-display text-4xl font-extrabold tracking-tight text-[#EEF2F7] md:text-5xl">
          How Fable built this
        </h1>

        <section className="mt-12">
          <h2 className="fable-display text-xl font-bold text-[#EEF2F7]">The brief</h2>
          <p className="mt-3 leading-relaxed text-[#8A94A8]">
            Rebuild the RippleUGC landing page as a design capability
            showcase: a parallel route that sells the product to UGC creators
            and, at the same time, demonstrates what Claude Fable 5 can do in
            web design. The existing landing page stays untouched.
          </p>
        </section>

        <section className="mt-10">
          <h2 className="fable-display text-xl font-bold text-[#EEF2F7]">The concept</h2>
          <p className="mt-3 leading-relaxed text-[#8A94A8]">
            The product is named Ripple for a reason: a creator drops one
            video and the system propagates it outward, across accounts,
            schedules, platforms and income, like rings on water. The page is
            called THE RIPPLE FIELD and lives inside one continuous world, a
            dark liquid-light field. Each section is a different state of
            water: open surface for the hero, a fast current for the grind
            marquee, a channel for the workflow, still pools for the feature
            bento, depth for the numbers, and a single suspended droplet for
            the finale. The visitor&apos;s cursor is the stone: moving and
            clicking on the hero pushes real ripples into the surface.
          </p>
        </section>

        <section className="mt-10">
          <h2 className="fable-display text-xl font-bold text-[#EEF2F7]">The techniques</h2>
          <p className="mt-3 leading-relaxed text-[#8A94A8]">
            The hero water is a custom GLSL shader in react-three-fiber: a
            ring buffer of up to twelve pointer ripples, each a damped
            sinusoidal ring, summed over a two-octave noise drift, with
            analytic normals feeding a fresnel rim, thin-film iridescence from
            a cosine palette, and one long anisotropic specular streak. The
            finale droplet is a second hand-written shader: an analytic glass
            sphere that refracts a field of slowly expanding rings twice, in
            and out at an index of 1.45, with a bright fresnel edge and a
            single specular point, no transmission material involved. The
            workflow panels use generative 2D canvases (a sinking stone, a
            self-filling calendar, broadcast rings, a rising chart), all pure
            functions of time so reduced motion can render a single still
            frame. Sections are choreographed with framer-motion scroll
            primitives: a velocity-reactive marquee and a sticky-pinned
            horizontal pan, with no raw scroll listeners anywhere. Type is
            route-scoped through next/font (Syne, Bricolage Grotesque,
            JetBrains Mono) on a locked single-theme dark system with one aqua
            accent. The numbers section imports the app&apos;s own pricing
            constants, so every figure on the page is computed from the same
            source the real pricing page renders.
          </p>
        </section>

        <section className="mt-10">
          <h2 className="fable-display text-xl font-bold text-[#EEF2F7]">The process</h2>
          <p className="mt-3 leading-relaxed text-[#8A94A8]">
            After the build, the page went through three fine-toothed
            iteration passes: full screenshot audits at 1440px and 390px, a
            written defect list per pass, and a complexify-or-cut decision on
            every element. Checks covered WCAG AA contrast, keyboard focus,
            prefers-reduced-motion fallbacks for every canvas and animation,
            and Core Web Vitals (the hero headline renders before the WebGL
            canvas fades in, and heavy scenes lazy-load in view only). Along
            the way one pass cut the stock transmission-material droplet and
            rebuilt it as the analytic shader described above, and the final
            pass caught a three.js uniform-cloning change that had silently
            frozen the hero water and its cursor ripples. The shipped page
            audits at Lighthouse 97 performance and 100 accessibility on
            desktop (73 performance on mobile emulation), with zero layout
            shift.
          </p>
        </section>

        <section className="mt-10 rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-6">
          <p className="leading-relaxed text-[#8A94A8]">
            Built end to end by{" "}
            <span className="text-[#EEF2F7]">Claude Fable 5</span> (Anthropic):
            concept, palette, typography, shaders, copy and code, directed by
            zero human design input.
          </p>
        </section>

        <p className="mt-12">
          <Link
            href="/fable"
            className="fable-mono text-sm text-[#4AE8C8] transition-colors hover:text-[#EEF2F7]"
          >
            Back to the page
          </Link>
        </p>
      </article>
    </div>
  );
}
