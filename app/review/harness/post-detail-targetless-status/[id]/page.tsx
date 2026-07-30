import { notFound } from "next/navigation";
import { PostDetailTargetlessStatus } from "@/e2e/visual/harness-components/PostDetailTargetlessStatus";

/**
 * Visual-verification harness — task #129, the post-detail page
 * (`app/posts/[id]/page.tsx`) targetless-row display. The `[id]` segment
 * mirrors the real route so the page's own `useParams()` resolves correctly
 * against the fixture id baked into the harness component.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function PostDetailTargetlessStatusHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return <PostDetailTargetlessStatus />;
}
