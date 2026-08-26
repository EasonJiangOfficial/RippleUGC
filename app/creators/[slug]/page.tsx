/**
 * GET /creators/[slug] — permanent redirect to the canonical public portfolio.
 *
 * The shareable creator page lives at /portfolio/[slug]. This route stays so
 * existing /creators/[slug] links keep working.
 */
import { permanentRedirect } from "next/navigation";

type Params = { params: Promise<{ slug: string }> };

export default async function CreatorProfileRedirect({ params }: Params) {
  const { slug } = await params;
  permanentRedirect(`/portfolio/${slug}`);
}
