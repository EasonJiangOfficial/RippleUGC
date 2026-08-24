"use client";

/**
 * Visual harness — the CLIENT half of posting maintenance mode.
 *
 * Real imports, no recreation: `PostingPausedProvider`, `PostingPausedNote`,
 * the real `Button` (with its new `requiresPosting` opt-in) and the real
 * `ApprovalCard`. Nothing here can drift from what ships.
 *
 * Both states render on ONE page, side by side, because the thing worth
 * looking at is the DIFFERENCE: the gated control has to read as unavailable
 * without becoming unreadable, and the planning controls beside it have to
 * look completely untouched.
 *
 * `ApprovalCard` takes props and returns callbacks (no fetch of its own), so
 * it is imported directly. Its video `<source>` points at a dead URL on
 * purpose: a harness must never reach a real bucket.
 */

import { ApprovalCard } from "@/components/brand/approvals/ApprovalCard";
import {
  PostingPausedProvider,
  PostingPausedNote,
} from "@/components/PostingPausedGate";
import { Button } from "@/components/ui/Button";
import type { ApprovalQueuePost } from "@/lib/approval/queue-types";

const POST: ApprovalQueuePost = {
  id: "harness-post-1",
  description:
    "Three things nobody tells you about switching to a cream cleanser.",
  scheduledAt: "2026-08-21T12:00:00.000Z",
  rejectionReason: null,
  createdAt: "2026-08-19T09:00:00.000Z",
  user: {
    id: "creator-1",
    name: "Alice Creator",
    email: "alice@example.com",
  },
  campaign: { id: "camp-1", name: "Summer Push" },
  video: {
    id: "vid-1",
    filename: "cream-cleanser.mp4",
    videoUrl: "https://harness.invalid/never-fetched.mp4",
  },
  targets: [
    {
      id: "t-1",
      connectedAccount: {
        id: "acc-1",
        platform: "tiktok",
        username: "@alicecreates",
      },
    },
  ],
};

function Column({ paused, label }: { paused: boolean; label: string }) {
  return (
    <PostingPausedProvider paused={paused}>
      <section className="flex min-w-0 flex-1 flex-col gap-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-themed-muted">
          {label}
        </h2>

        {/* A publish control on its own, with its visible reason. */}
        <div className="surface-card border border-themed rounded-2xl p-5 space-y-2">
          <p className="text-xs text-themed-dim">Composer submit</p>
          <Button variant="primary" size="lg" className="w-full" requiresPosting>
            Schedule Post
          </Button>
          <PostingPausedNote />
        </div>

        {/* Planning must look and behave exactly as it always has. */}
        <div className="surface-card border border-themed rounded-2xl p-5 space-y-2">
          <p className="text-xs text-themed-dim">
            Planning controls (never gated)
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm">
              Save draft
            </Button>
            <Button variant="secondary" size="sm">
              Attach video
            </Button>
            <Button variant="secondary" size="sm">
              Send clips to editor
            </Button>
            <Button variant="ghost" size="sm">
              Move to tomorrow
            </Button>
          </div>
        </div>

        {/* The real brand approval card. Approve is a publish action. */}
        <ApprovalCard
          post={POST}
          onApprove={async () => {}}
          onReject={async () => {}}
        />
      </section>
    </PostingPausedProvider>
  );
}

export function PostingPausedGateStates() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <h1 className="mb-1 text-lg font-semibold text-themed">
        Posting paused: the client gate
      </h1>
      <p className="mb-6 text-sm text-themed-muted">
        Left column is POSTING_PAUSED=true. Right column is posting live. Only
        the publish controls differ.
      </p>
      <div className="flex flex-col gap-8 lg:flex-row lg:gap-6">
        <Column paused label="Posting paused" />
        <Column paused={false} label="Posting live" />
      </div>

      {/* END-TO-END row: deliberately NOT wrapped in a local provider, so it
          inherits the one app/layout.tsx mounts from the server-read
          POSTING_PAUSED. Capture this page once with the env var set and once
          without: this row must flip, which is the proof that the real flag
          reaches a real control and not just the harness's own prop. */}
      <div
        data-testid="posting-paused-env-row"
        className="mt-8 surface-card border border-themed rounded-2xl p-5 space-y-2"
      >
        <p className="text-xs text-themed-dim">
          Inherited from the server (no local provider): reflects the real
          POSTING_PAUSED env var
        </p>
        <Button variant="primary" size="lg" requiresPosting>
          Schedule Post
        </Button>
        <PostingPausedNote className="justify-start text-left" />
      </div>
    </div>
  );
}
