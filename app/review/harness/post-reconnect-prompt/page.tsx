import { notFound } from "next/navigation";
import { PostReconnectPromptStates } from "./PostReconnectPromptStates";

/**
 * Visual-verification harness — the tracking-only notice on the posting
 * surfaces (owner, 2026-11-03: *"then in the ui if they want to post tell them
 * to connect their accounts again to post"*). The REAL platforms step and the
 * REAL notice, on fixture accounts. No network, no login.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function PostReconnectPromptHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: tracking-only notice on posting surfaces
          </h1>
          <p className="mt-1 text-xs text-themed-muted">
            One tracking-only account beside a login account, several, and only
            tracking-only accounts (the notice replaces the empty state). Judge
            wrapping at 375px.
          </p>
        </div>
        <PostReconnectPromptStates />
      </div>
    </div>
  );
}
