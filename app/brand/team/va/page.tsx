import { LeaderVaOverviewView } from "@/components/team/LeaderVaOverviewView";

export default function BrandVaOverviewPage() {
  return (
    <LeaderVaOverviewView
      overviewEndpoint="/api/brand/team/vas/overview"
      pageBase="/brand/team/va"
      teamHref="/brand/team"
    />
  );
}
