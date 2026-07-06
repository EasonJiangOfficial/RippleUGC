import { LeaderEditorOverviewView } from "@/components/team/LeaderEditorOverviewView";

export default function CommunityEditorOverviewPage() {
  return (
    <LeaderEditorOverviewView
      overviewEndpoint="/api/community/team/editors/overview"
      pageBase="/community/team/editors"
      teamHref="/community/team"
    />
  );
}
