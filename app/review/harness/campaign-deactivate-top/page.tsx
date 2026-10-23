import { notFound } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { CampaignDeactivateControl } from "@/components/campaigns/CampaignDeactivateControl";

/**
 * Visual-verification harness: deactivate sits on the campaign title row,
 * not inside Revenue Tracking. Real PageHeader + real control. Fixture
 * only, no live query. Gated out of production builds.
 */
export default function CampaignDeactivateTopHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] space-y-12">
      <section className="space-y-4">
        <p className="font-mono text-micro uppercase text-themed-muted">
          Active campaign
        </p>
        <div>
          <Link
            href="/campaigns"
            className="mb-4 inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
          >
            <ChevronLeft className="h-4 w-4" />
            Campaigns
          </Link>
          <PageHeader
            description="Creator campaign used to check the header placement."
            title={<span className="min-w-0 truncate">Spring Push</span>}
            actions={
              <CampaignDeactivateControl
                archivedAt={null}
                toggling={false}
                onDeactivate={() => undefined}
                onReactivate={() => undefined}
              />
            }
          />
        </div>
      </section>

      <section className="space-y-4">
        <p className="font-mono text-micro uppercase text-themed-muted">
          Deactivated campaign
        </p>
        <div>
          <Link
            href="/campaigns"
            className="mb-4 inline-flex items-center gap-1.5 text-body-sm text-themed-muted"
          >
            <ChevronLeft className="h-4 w-4" />
            Campaigns
          </Link>
          <PageHeader
            description="Same header after a soft-archive."
            title={<span className="min-w-0 truncate">Spring Push</span>}
            actions={
              <CampaignDeactivateControl
                archivedAt="2026-08-01T00:00:00.000Z"
                toggling={false}
                onDeactivate={() => undefined}
                onReactivate={() => undefined}
              />
            }
          />
        </div>
      </section>
    </div>
  );
}
