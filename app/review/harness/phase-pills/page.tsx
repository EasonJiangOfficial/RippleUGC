import { notFound } from "next/navigation";
import { PhasePillStates } from "@/e2e/visual/harness-components/PhasePillStates";

/**
 * Visual-verification harness — planner phase pills. See `e2e/visual/README.md`.
 *
 * Renders the REAL `PHASE_PILL_STYLES` map (a real import, not a copy, so it
 * cannot drift) on both surfaces a pill can land on, in both themes.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function PhasePillsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: planner phase pills
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            Three bugs met here. First, three of these six pills were{" "}
            <strong>purged by Tailwind</strong> and had never rendered — the
            style map lived under <code>lib/</code>, which is not in the content
            globs, so a class survived only if some scanned file happened to use
            the identical string. Then the rewrite onto tokens introduced a
            second: the plate is a tint of the label&rsquo;s own colour, so it
            drags the background toward the foreground and spends the contrast
            headroom each token was chosen for. At 16% the Posted pill measured
            4.42:1 against its own plate, under the 4.5:1 AA bar that 11px text
            requires. A third bug (#1291) backported an earlier form that mixed
            the plate with <code>transparent</code> instead of{" "}
            <code>var(--surface)</code>, making it translucent so whatever a row
            painted underneath bled through. The plate now mixes into{" "}
            <code>var(--surface)</code> and is opaque, so every row below should
            look identical — that is exactly what the{" "}
            <em>hovered row</em> below exists to prove.
          </p>
        </div>
        <PhasePillStates />
      </div>
    </div>
  );
}
