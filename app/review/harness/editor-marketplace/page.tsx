import { notFound } from "next/navigation";
import { EditorMarketplaceStates } from "@/e2e/visual/harness-components/EditorMarketplaceStates";

/**
 * Visual-verification harness — the EDITOR marketplace
 * (`components/editor/EditorMarketplaceBoard.tsx` and its container
 * `EditorMarketplaceView.tsx`, owner spec Q12.2 / Q12.4 / Q14).
 *
 * `?case=empty|populated|claimed|claimed-uploading|claimed-failed|delivered|timeouts|inactive|capacity|error|live`
 *
 * `live` renders the REAL container over a stubbed `window.fetch`, so the
 * capture proves the page is wired end to end and not merely that a fixture
 * renders. Every other case renders the REAL board on fixtures — it owns no
 * transport, so there is nothing to stub.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. That is the whole security story — no auth check is needed
 * because there is no reachable production URL, and the stub means no request
 * from here can ever touch the (production) database.
 */
const CASES = [
  "empty",
  "populated",
  "claimed",
  "claimed-multi",
  // The delivery box's own states — see `EditorMarketplaceStates`. `claimed`
  // covers empty and (after attaching through the real picker) attached.
  "claimed-uploading",
  "claimed-failed",
  "delivered",
  "timeouts",
  "inactive",
  // The 6-job cap (owner, 2026-08-08). Byte-for-byte `populated` with the
  // server's capacity at 1/1, so a diff of the two captures isolates the whole
  // feature.
  "capacity",
  "error",
  "live",
] as const;

export default async function EditorMarketplaceHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = (CASES as readonly string[]).includes(raw ?? "")
    ? (raw as string)
    : "populated";

  return <EditorMarketplaceStates kase={kase} />;
}
