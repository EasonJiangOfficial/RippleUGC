/**
 * Visual-verification harness — AccountReconnectBanner, every account-block
 * class side by side.
 *
 * Fidelity level 3 from `e2e/visual/README.md` ("real import"), and here it is
 * the cheapest option: the banner takes `logs` as a prop and fetches nothing,
 * so the REAL component is imported and rendered. Nothing can drift.
 */
import { AccountReconnectBanner } from "@/components/posts/AccountReconnectBanner";
import type { HarnessBannerCase } from "@/e2e/visual/fixtures/account-reconnect-banner";

export function AccountReconnectBannerStates({
  cases,
}: {
  cases: readonly HarnessBannerCase[];
}) {
  return (
    <div className="space-y-8">
      {cases.map((c) => (
        <div key={c.id} className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-themed/50">
            {c.label}
          </p>
          {/* max-w-3xl approximates the post-detail column the banner sits in. */}
          <div className="max-w-3xl">
            <AccountReconnectBanner logs={c.logs} />
          </div>
        </div>
      ))}
    </div>
  );
}
