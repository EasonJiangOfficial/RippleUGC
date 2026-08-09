"use client";

// The Engagement page used to surface the auto-warmup bot (session history,
// live viewer, "Start Warmup"). The bot was fully removed in the Tier B
// warmup-strip cleanup (owner decision 2026-07-12: VAs do warmups, not a
// bot) — the backend routes, worker, and engine it depended on no longer
// exist. This page stays as a redirect stub only so a stray bookmark/link to
// /engagement never 404s; the original implementation is preserved in git
// history (see the commit that introduced this stub) if ever needed again.
//
// 2026-08-08: the REST of the in-app warmup product (the human VA warmup queue,
// the per-post runsheet, the paid add-on) was deleted too — see the full
// tombstone in lib/posts/warmup-gate.ts. This stub is DELIBERATELY KEPT: it is
// three lines, it costs nothing, and deleting it would 404 bookmarks that are
// less than a month old. Retire it whenever the bookmark risk is gone.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function EngagementPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/dashboard");
  }, [router]);
  return null;
}
