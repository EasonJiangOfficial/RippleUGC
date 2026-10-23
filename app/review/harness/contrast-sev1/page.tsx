import { notFound } from "next/navigation";
import { ContrastSev1Controls } from "@/e2e/visual/harness-components/ContrastSev1Controls";

/**
 * Visual-verification harness — the severity-1 contrast findings.
 * See `e2e/visual/README.md`.
 *
 * Every control here is one a human could not read: the escrow money gates and
 * the brand-merge button (unreadable in Night, where --color-success/-warning/
 * -danger flip to LIGHT hues under a hardcoded `text-white`), and the
 * light-mode set that vanishes on the #FFFFFF card surface.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function ContrastSev1Harness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-themed">
          Harness: severity-1 contrast
        </h1>
        <p className="mt-1 text-xs text-themed/50">
          Capture in BOTH themes. The first seven blocks are Night bugs; the
          last six are Day bugs (Day is the app default, so they outrank).
        </p>
      </div>
      <ContrastSev1Controls />
    </div>
  );
}
