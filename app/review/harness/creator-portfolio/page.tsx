import Link from "next/link";
import { notFound } from "next/navigation";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";
import { HARNESS_PUBLIC_PORTFOLIO } from "@/e2e/visual/fixtures/creator-portfolio";

/**
 * Visual-verification harness — the public creator portfolio.
 * See `e2e/visual/README.md`. Gated out of production builds.
 *
 * Imports the REAL public shell + CreatorProfileView against a rich fixture.
 */
export default function CreatorPortfolioHarness() {
  if (process.env.NODE_ENV === "production") notFound();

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
      <CreatorProfileView profile={HARNESS_PUBLIC_PORTFOLIO} />
    </main>
  );
}
