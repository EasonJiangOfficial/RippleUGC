/**
 * /community/view/[creatorId] — the read-only "View as" landing.
 *
 * A community leader is redirected here after POST /api/community/impersonate/
 * [creatorId] sets the `rc_impersonate` cookie. This page renders the
 * IMPERSONATED creator's dashboard READ-ONLY: the client child fetches the
 * normal creator GET APIs (/api/dashboard, /api/community/impersonate/status),
 * which transparently return the impersonated creator's data because
 * `resolveActingUserId` reads the httpOnly cookie server-side. Same-origin
 * client `fetch` forwards that cookie automatically — no extra plumbing.
 *
 * This route lives under app/community/, so the community layout guard already
 * restricts it to COMMUNITY leaders, and the ImpersonationBanner (mounted in
 * AppLayout) shows the "viewing as … — Exit" bar. All mutations are blocked
 * server-side by the middleware impersonation guard. See
 * docs/plans/community-feature.md.
 */
import { Suspense } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { ViewAsCreatorClient } from "./ViewAsCreatorClient";

export default async function ViewAsCreatorPage({
  params,
}: {
  params: Promise<{ creatorId: string }>;
}) {
  const { creatorId } = await params;

  return (
    <Suspense
      fallback={
        <div className="flex min-h-[60vh] items-center justify-center">
          <Spinner size="lg" />
        </div>
      }
    >
      <ViewAsCreatorClient creatorId={creatorId} />
    </Suspense>
  );
}
