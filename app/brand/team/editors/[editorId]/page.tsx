"use client";

import { useParams } from "next/navigation";
import { LeaderEditorDetailView } from "@/components/team/LeaderEditorDetailView";

export default function BrandEditorDetailPage() {
  const params = useParams<{ editorId: string }>();
  const editorId = params?.editorId ?? "";
  if (!editorId) return null;

  return (
    <LeaderEditorDetailView
      editorId={editorId}
      detailEndpoint={`/api/brand/team/editors/${editorId}`}
      overviewHref="/brand/team?tab=editors"
    />
  );
}
