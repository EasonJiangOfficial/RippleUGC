/**
 * "View portfolio" link shown per creator on the brand + community dashboards.
 * Opens the creator's PUBLIC marketplace portfolio (/portfolio/[slug]) in a new
 * tab. Renders nothing when href is null, so callers can drop it in
 * unconditionally. Pure presentational — safe in any tree.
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
        "inline-flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-themed/80 transition hover:border-white/20 hover:text-themed",
        className,
      )}
    >
      View portfolio ↗
    </Link>
  );
}
