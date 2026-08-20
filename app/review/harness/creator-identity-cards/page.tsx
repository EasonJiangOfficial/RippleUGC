import { notFound } from "next/navigation";
import { PopularCreatorCard } from "@/components/inspiration/PopularCreatorCard";
import {
  HARNESS_CARDS_AFTER,
  HARNESS_CARDS_BEFORE,
} from "@/e2e/visual/fixtures/creator-identity-cards";
import { formatHandle } from "@/lib/platform-display";

/**
 * Visual-verification harness — creator-card identity (displayName) states.
 *
 * Imports the REAL `components/inspiration/PopularCreatorCard` (it is
 * fetch-free and fully props-driven), not a copy — so this cannot drift.
 *
 * Gated out of production builds; renders only under `next dev`. Fixture data
 * only, never a live query. See `e2e/visual/README.md`.
 */
export default function CreatorIdentityCardsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: creator card identity (displayName)
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            PopularCreatorCard renders{" "}
            <code>displayName || `${formatHandle("{username}")}`</code> as the primary line
            and <code>@username</code> as the secondary. Before the 2026-07-26
            fix, displayName was NULL on 630/630 rows, so BOTH lines rendered
            the same handle.
          </p>
        </div>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            BEFORE — displayName NULL (every row in production until today)
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {HARNESS_CARDS_BEFORE.map((c) => (
              <PopularCreatorCard key={c.id} creator={c} />
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            AFTER — displayName populated (real post-merge production values)
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {HARNESS_CARDS_AFTER.map((c) => (
              <PopularCreatorCard key={c.id} creator={c} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
