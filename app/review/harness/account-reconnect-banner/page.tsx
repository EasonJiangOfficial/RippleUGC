import { notFound } from "next/navigation";
import { HARNESS_BANNER_CASES } from "@/e2e/visual/fixtures/account-reconnect-banner";
import { AccountReconnectBannerStates } from "@/e2e/visual/harness-components/AccountReconnectBannerStates";

/**
 * Visual-verification harness — AccountReconnectBanner account-block classes.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture PostLogs only — never a live query.
 */
export default function AccountReconnectBannerHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: AccountReconnectBanner states
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            The real component. The new case is the{" "}
            <em>Meta identity checkpoint</em>: it must NOT say
            &quot;reconnect&quot;, must link to Meta rather than{" "}
            <code>/accounts</code>, and must stack cleanly when a multi-target
            post also has a genuine reconnect failure. Judge wrapping of the
            longer body copy at 390px.
          </p>
        </div>
        <AccountReconnectBannerStates cases={HARNESS_BANNER_CASES} />
      </div>
    </div>
  );
}
