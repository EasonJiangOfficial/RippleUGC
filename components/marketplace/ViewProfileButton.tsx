/**
 * "View profile" link shown per creator on the brand + community dashboards.
 * Opens the creator's PUBLIC marketplace profile (/creators/[slug]) in a new
 * tab. Renders nothing when the creator isn't listed (href null), so callers can
 * drop it in unconditionally. Pure presentational — safe in any tree.
 */
import Link from "next/link";
import { cn } from "@/lib/utils";

export function ViewProfileButton({
  href,
  className,
}: {
  href: string | null;
  className?: string;
}) {
  if (!href) return null;
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-themed transition hover:border-[var(--focus)] hover:text-themed",
        className,
      )}
    >
      View profile ↗
    </Link>
  );
}
