import { notFound } from "next/navigation";
import { AdminCurationSurfaces } from "@/e2e/visual/harness-components/AdminCurationSurfaces";

/**
 * Visual-verification harness — Popular Creators — Demote vs Remove, and the simplified Corpus Tools.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Renders the REAL AdminInspirationTab against stubbed fixture data (its
 * `fetch` is stubbed in the browser), so nothing here queries a database.
 * Gated out of production builds: `next build`/`next start`/every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function AdminCurationHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Popular Creators — Demote vs Remove, and the simplified Corpus Tools
        </h1>
        <AdminCurationSurfaces view="popular" />
      </div>
    </div>
  );
}
