import { notFound } from "next/navigation";
import { AdminNavBadgeStates } from "@/e2e/visual/harness-components/AdminNavBadgeStates";

/**
 * Visual-verification harness — System Health tab badge states.
 * See `e2e/visual/README.md`.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function AdminNavBadgeHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: System Health badge states
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The badge only had two states, red and muted, so a WARN was
            invisible. The third rung is amber, for a warning that has stopped
            being transient. It has to read as &ldquo;look at this soon&rdquo;
            without reading as &ldquo;this is on fire&rdquo;.
          </p>
        </div>
        <AdminNavBadgeStates />
      </div>
    </div>
  );
}
