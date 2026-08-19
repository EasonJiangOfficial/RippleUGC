"use client";

import { useParams } from "next/navigation";
import { LeaderEditorDetailView } from "@/components/team/LeaderEditorDetailView";

export default function CommunityEditorDetailPage() {
  const params = useParams<{ editorId: string }>();
  const editorId = params?.editorId ?? "";
  if (!editorId) return null;

  return (
    <LeaderEditorDetailView
      editorId={editorId}
      detailEndpoint={`/api/community/team/editors/${editorId}`}
      overviewHref="/community/team?tab=editors"
    />
  );
}
