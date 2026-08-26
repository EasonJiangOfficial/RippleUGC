/**
 * GET /portfolio/[slug] — PUBLIC creator portfolio page.
 *
 * This page IS the shareable portfolio for brands. Server-rendered + ISR
 * (revalidate). No auth (not under any guarded middleware prefix). Built from
 * the public-safe CreatorPublicProfile (getPublicCreatorProfile), resolved by
 * User.marketplaceSlug — so EVERY non-hidden creator has a portfolio page,
 * with or without a listed Portfolio row (a legacy listed-portfolio slug still
 * resolves too). 404s when the slug doesn't resolve, the creator is hidden, or
 * isn't a creator.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicCreatorProfile } from "@/lib/marketplace/profile";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";
import { redirectOwnerFromPortfolioIfOnboardingLocked } from "@/lib/creator/require-onboarding-nav";

/** Re-fetch live stats at most every 5 minutes (ISR). */
export const revalidate = 300;

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) return { title: "Creator not found | RippleUGC" };

  const title = `${profile.displayName} | Portfolio on RippleUGC`;
  const description =
    profile.headline ??
    (profile.bio
      ? profile.bio.slice(0, 155)
      : `See ${profile.displayName}'s work, reach, and brand partnerships.`);
  const canonical = `/portfolio/${profile.slug}`;
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      title,
      description,
      type: "profile",
      url: canonical,
      ...(profile.avatarUrl ? { images: [{ url: profile.avatarUrl }] } : {}),
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function CreatorPortfolioPage({ params }: Params) {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) notFound();
  await redirectOwnerFromPortfolioIfOnboardingLocked(slug);

  return (
    <main className="min-h-screen bg-[var(--background)] text-themed">
      <nav className="border-b border-themed">
        <div className="mx-auto flex max-w-5xl items-center px-5 py-4">
          <Link href="/" aria-label="RippleUGC home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-black.webp"
              alt="RippleUGC"
              className="h-7 w-auto dark:hidden"
              width={1353}
              height={341}
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="RippleUGC"
              className="hidden h-7 w-auto dark:block"
              width={1353}
              height={341}
            />
          </Link>
        </div>
      </nav>
      <CreatorProfileView profile={profile} />
    </main>
  );
}
