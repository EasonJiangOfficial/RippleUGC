import { notFound } from "next/navigation";
import { InlineReconnectHarness } from "@/e2e/visual/harness-components/InlineReconnectStates";

/**
 * Visual-verification harness — the inline Reconnect control.
 *
 * The composer's TikTok panel talks to a REAL endpoint
 * (`/api/accounts/<id>/tiktok-creator-info`), so its error state cannot be
 * faked with a fixture the way a log-driven banner can. Pass `?accountId=` a
 * seeded TikTok account whose credential is dead and the panel fails for the
 * genuine reason, error copy and all — which is the whole point of looking at
 * it.
 *
 * Gated out of production builds exactly like every other harness route.
 */
export default async function InlineReconnectHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ accountId?: string; theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { accountId, theme } = await searchParams;

  return (
    /* `?theme=dark` applies `.dark` SERVER-SIDE. A post-load
       `classList.add("dark")` is reverted by the theme provider on boot, so a
       "dark" screenshot taken that way is really a light one. */
    <div
      className={`min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8 ${theme === "dark" ? "dark" : ""}`}
    >
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: inline Reconnect control
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Every surface that tells a creator to reconnect now offers the
            button in place. Judge it at 390px, and in both themes.
          </p>
        </div>
        <InlineReconnectHarness accountId={accountId ?? null} />
      </div>
    </div>
  );
}
