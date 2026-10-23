import { redirect, notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getCreatorEditRequest } from "@/lib/editor/creator-requests";
import { CreatorEditRequestDetail } from "@/components/editing/CreatorEditRequestDetail";
export const dynamic = "force-dynamic";
export const metadata = { title: "Editor request", robots: { index: false, follow: false } };
export default async function EditorRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireSession();
  if (error) redirect("/login");
  const { id } = await params;
  const request = await getCreatorEditRequest(userId!, id);
  if (!request) notFound();
  // Existing linked requests retain their planner's current approval/video guards.
  if (request.scheduledPostId) redirect(`/posts/create?tab=planner&post=${encodeURIComponent(request.scheduledPostId)}`);
  return <CreatorEditRequestDetail requestId={id} />;
}
