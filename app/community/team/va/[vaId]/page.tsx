"use client";

import { useParams } from "next/navigation";
import { LeaderVaDetailView } from "@/components/team/LeaderVaDetailView";

export default function CommunityVaDetailPage() {
  const params = useParams<{ vaId: string }>();
  const vaId = params?.vaId ?? "";
  if (!vaId) return null;

  return (
    <LeaderVaDetailView
      vaId={vaId}
      detailEndpoint={`/api/community/team/vas/${vaId}`}
      overviewHref="/community/team?tab=vas"
    />
  );
}
