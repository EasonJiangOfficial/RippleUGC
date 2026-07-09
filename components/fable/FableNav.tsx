import Link from "next/link";

/**
 * Slim one-line nav (68px) floating over the hero water. It scrolls away
 * with the hero: the page below is a single immersive world.
 */
export function FableNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <nav
        aria-label="Primary"
        className="mx-auto flex h-[68px] w-full max-w-[1400px] items-center justify-between px-5 md:px-10"
      >
        <Link
          href="/fable"
          className="fable-display text-[17px] font-bold tracking-tight text-[#EEF2F7]"
        >
          RippleUGC
        </Link>
        <div className="flex items-center gap-4 md:gap-7">
          <Link
            href="/pricing"
            className="text-sm text-[#C6CFDD] transition-colors hover:text-[#EEF2F7]"
          >
            Pricing
          </Link>
          <Link
            href="/login"
            className="text-sm text-[#C6CFDD] transition-colors hover:text-[#EEF2F7]"
          >
            Log in
          </Link>
          <Link
            href="/register"
            className="rounded-full bg-[#4AE8C8] px-4 py-2 text-sm font-medium text-[#05070E] transition-transform hover:-translate-y-px active:scale-[0.98] md:px-5"
          >
            Start free
          </Link>
        </div>
      </nav>
    </header>
  );
}
