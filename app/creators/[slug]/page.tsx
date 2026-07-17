/**
 * GET /creators/[slug] — PUBLIC creator profile page.
 *
 * Server-rendered + ISR (revalidate). No auth (not under any guarded
 * middleware prefix). Built from the public-safe CreatorPublicProfile
 * (getPublicCreatorProfile), resolved by User.marketplaceSlug — so EVERY
 * non-hidden creator has a profile, with or without a portfolio (a legacy
 * listed-portfolio slug still resolves too). 404s when the slug doesn't resolve,
 * the creator is hidden, or isn't a creator. SEO: per-creator title/description
 * + OG, canonical to this page (the bespoke generated site, when live, is the
 * secondary link).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getPublicCreatorProfile,
  isEstablishedPublicProfile,
} from "@/lib/marketplace/profile";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";

/** Re-fetch live stats at most every 5 minutes (ISR). */
export const revalidate = 300;

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) return { title: "Creator not found — RippleUGC" };

  const title = `${profile.displayName} — UGC creator on RippleUGC`;
  const description =
    profile.headline ??
    (profile.bio ? profile.bio.slice(0, 155) : `See ${profile.displayName}'s work, reach, and brand partnerships.`);
  const canonical = `/creators/${profile.slug}`;
  // A verified creator's page always resolves so they can share their own link,
  // but keep an unsubstantiated ("empty shell") profile OUT of search indexes:
  // Googlebot must not be able to DISCOVER a low-quality/abusive profile. An
  // ESTABLISHED profile (connected-account activity OR portfolio content) stays
  // indexable. noindex only takes effect on the NEXT crawl — it does not retro-
  // actively purge already-indexed pages (owner must Request Review in Search
  // Console to lift the existing Safe Browsing flag).
  const established = isEstablishedPublicProfile(profile);
  return {
    title,
    description,
    alternates: { canonical },
    ...(established
      ? {}
      : { robots: { index: false, follow: false } }),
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

export default async function CreatorProfilePage({ params }: Params) {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) notFound();

  return (
    <main className="min-h-screen bg-white text-gray-700">
      <nav className="border-b border-gray-200">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <Link href="/" aria-label="RippleUGC home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.webp" alt="RippleUGC" className="h-7 w-auto" width={1353} height={341} />
          </Link>
          <Link
            href="/marketplace"
            className="text-sm text-gray-500 transition hover:text-gray-900"
          >
            Browse creators
          </Link>
        </div>
      </nav>
      <CreatorProfileView profile={profile} />
    </main>
  );
}
