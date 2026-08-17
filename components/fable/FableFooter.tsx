import Link from "next/link";

/**
 * S7 - one quiet line. Hairline top border, three groups, nothing else.
 */
export function FableFooter() {
  return (
    <footer className="border-t border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)]">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col items-center justify-between gap-4 px-5 py-8 md:flex-row md:px-10">
        <span className="fable-display text-sm font-bold tracking-tight text-[#EEF2F7]">
          RippleUGC
        </span>
        <nav aria-label="Footer" className="flex items-center gap-3 text-sm text-[#8A94A8]">
          <Link href="/pricing" className="transition-colors hover:text-[#EEF2F7]">
            Pricing
          </Link>
          <span aria-hidden="true" className="text-[color-mix(in_srgb,var(--loud-text)_20%,transparent)]">
            &middot;
          </span>
          <Link href="/login" className="transition-colors hover:text-[#EEF2F7]">
            Log in
          </Link>
          <span aria-hidden="true" className="text-[color-mix(in_srgb,var(--loud-text)_20%,transparent)]">
            &middot;
          </span>
          <Link href="/privacy" className="transition-colors hover:text-[#EEF2F7]">
            Privacy
          </Link>
        </nav>
        <Link
          href="/fable/guide"
          className="fable-mono text-xs text-[#8A94A8] transition-colors hover:text-[#4AE8C8]"
        >
          Designed &amp; engineered by Claude Fable 5
        </Link>
      </div>
    </footer>
  );
}
