import { LeaderEditorOverviewView } from "@/components/team/LeaderEditorOverviewView";

export default function BrandEditorOverviewPage() {
  return (
    <LeaderEditorOverviewView
      overviewEndpoint="/api/brand/team/editors/overview"
      pageBase="/brand/team/editors"
      teamHref="/brand/team"
    />
  );
}
