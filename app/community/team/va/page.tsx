import { LeaderVaOverviewView } from "@/components/team/LeaderVaOverviewView";

export default function CommunityVaOverviewPage() {
  return (
    <LeaderVaOverviewView
      overviewEndpoint="/api/community/team/vas/overview"
      pageBase="/community/team/va"
      teamHref="/community/team"
    />
  );
}
