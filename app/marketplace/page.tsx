/**
 * GET /marketplace — DISABLED (owner directive 2026-07-17).
 *
 * The public creator discovery directory has been taken down. This route now
 * renders the app's 404 via notFound(), so /marketplace is not reachable. The
 * entire original implementation is preserved (commented out) below so it can
 * be restored verbatim: delete this disabled default export, then un-comment
 * the block beneath it (strip the leading "// ").
 */
import { notFound } from "next/navigation";

export default function MarketplacePage(): never {
  notFound();
}

// ----------------------------------------------------------------------------
// ORIGINAL IMPLEMENTATION (disabled — restore by un-commenting) ---------------
// ----------------------------------------------------------------------------
// /**
//  * GET /marketplace — PUBLIC creator discovery directory.
//  *
//  * Server-rendered first page (SEO) + ISR, hydrated into MarketplaceClient for
//  * interactive search/filter/sort/pagination. No auth (not under a guarded
//  * middleware prefix). Initial filters are read from the query string so a
//  * shared filtered URL renders correctly on first paint.
//  */
// import type { Metadata } from "next";
// import Link from "next/link";
// import { getMarketplaceDirectory } from "@/lib/marketplace/directory";
// import { MarketplaceClient } from "@/components/marketplace/MarketplaceClient";
// import type {
//   MarketplacePlatform,
//   MarketplaceSort,
// } from "@/lib/marketplace/types";
//
// export const revalidate = 120;
//
// export const metadata: Metadata = {
//   title: "Find UGC creators — RippleUGC Marketplace",
//   description:
//     "Browse vetted UGC creators by niche, platform, and reach. View real performance — total views, followers, and recent work — then reach out.",
//   alternates: { canonical: "/marketplace" },
//   openGraph: {
//     title: "Find UGC creators — RippleUGC Marketplace",
//     description:
//       "Browse vetted UGC creators by niche, platform, and reach.",
//     url: "/marketplace",
//     type: "website",
//   },
// };
//
// const SORTS = new Set(["views", "followers", "videos", "newest"]);
// const PLATFORMS = new Set(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]);
//
// type SearchParams = {
//   searchParams: Promise<Record<string, string | string[] | undefined>>;
// };
//
// function first(v: string | string[] | undefined): string | undefined {
//   return Array.isArray(v) ? v[0] : v;
// }
//
// export default async function MarketplacePage({ searchParams }: SearchParams) {
//   const sp = await searchParams;
//   const q = (first(sp.q) ?? "").slice(0, 120);
//   const sortRaw = first(sp.sort);
//   // Default to "Most views" — the most useful default for brands browsing for
//   // reach (overridable via ?sort=newest|followers|videos).
//   const sort: MarketplaceSort = (sortRaw && SORTS.has(sortRaw) ? sortRaw : "views") as MarketplaceSort;
//   const platRaw = first(sp.platform);
//   const platform = (platRaw && PLATFORMS.has(platRaw) ? platRaw : null) as MarketplacePlatform | null;
//   const pageNum = Math.max(1, Number.parseInt(first(sp.page) ?? "1", 10) || 1);
//
//   const initial = await getMarketplaceDirectory({
//     q: q || undefined,
//     sort,
//     platform: platform ?? undefined,
//     page: pageNum,
//   });
//
//   return (
//     <main className="min-h-screen bg-[var(--background)] text-themed-muted">
//       <nav className="border-b border-themed">
//         <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
//           <Link href="/" aria-label="RippleUGC home">
//             {/* eslint-disable-next-line @next/next/no-img-element */}
//             <img src="/logo-black.webp" alt="RippleUGC" className="h-7 w-auto dark:invert" width={1353} height={341} />
//           </Link>
//           <Link
//             href="/login"
//             className="text-sm text-themed-muted transition hover:text-themed"
//           >
//             Sign in
//           </Link>
//         </div>
//       </nav>
//
//       <div className="mx-auto max-w-6xl px-5 py-12 sm:py-16">
//         <header className="max-w-2xl">
//           <h1 className="text-4xl font-semibold text-themed sm:text-5xl">
//             Find your next UGC <em className="font-display italic text-blue-600 dark:text-blue-500">creator</em>
//           </h1>
//           <p className="mt-3 text-lg text-themed-muted">
//             Browse creators by niche, platform, and real reach. Every profile
//             shows live performance — views, followers, and recent work.
//           </p>
//         </header>
//
//         <div className="mt-10">
//           <MarketplaceClient
//             initial={initial}
//             initialParams={{ q, sort, platform }}
//           />
//         </div>
//       </div>
//     </main>
//   );
// }
