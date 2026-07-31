import { notFound } from "next/navigation";
import { PostCard } from "@/components/posts/PostCard";

/**
 * Visual-verification harness — task #129, `PostCard`'s targetless-row
 * display (the campaign-detail page's post list, and the dashboard's recent-
 * posts card). `PostCard` is purely presentational (props in, no fetch), so
 * this renders it directly — full fidelity, nothing to stub.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function PostCardTargetlessStatusHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-2xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: PostCard targetless-row display (task #129)
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            Card 1 has a finished video and zero targets — must show a red
            &ldquo;Incomplete&rdquo; pill, never the raw SCHEDULED badge. Card
            2 is videoless and targetless too, but carries a live campaign
            (genuinely mid-pipeline) — must NOT be mislabeled Incomplete. Card
            3 has a target attached and shows the normal SCHEDULED badge.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-themed-dim">
            1. Finished video, zero targets (incident class)
          </div>
          <PostCard
            id="p-incomplete"
            description="Ready to post, no destination account"
            status="SCHEDULED"
            video={{ id: "v1", filename: "clip-final.mp4" }}
            targets={[]}
            scheduledAt="2026-07-28T15:00:00.000Z"
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-themed-dim">
            2. Genuinely mid-pipeline (videoless, live campaign)
          </div>
          <PostCard
            id="p-midpipeline"
            description=""
            status="SCHEDULED"
            video={null}
            targets={[]}
            campaignId="camp-1"
            scheduledAt="2026-07-29T09:00:00.000Z"
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-themed-dim">
            3. Healthy — target attached
          </div>
          <PostCard
            id="p-healthy"
            description="Morning routine, take 3"
            status="SCHEDULED"
            video={{ id: "v2", filename: "clip-ready.mp4" }}
            targets={[
              {
                id: "t1",
                connectedAccount: { platform: "tiktok", username: "creator" },
                viewCount: null,
              },
              {
                id: "t2",
                connectedAccount: { platform: "instagram", username: "creator" },
                viewCount: 1200,
              },
            ]}
            scheduledAt="2026-07-28T18:00:00.000Z"
          />
        </div>
      </div>
    </div>
  );
}
