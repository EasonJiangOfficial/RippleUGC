import { cn } from "@/lib/utils";

/**
 * The Ripple ICON mark — the square wave glyph, light/dark pair.
 *
 * This is the REAL brand asset (`/Profile-black.webp`, `/Profile-white.webp`),
 * not a redrawn approximation: the same pair the wordmark uses, cropped to the
 * square mark instead of the full lockup. Nothing here is new art.
 *
 * It is the icon-sized sibling of `RippleWordmark` (components/layout/Sidebar.tsx)
 * and follows that component's rules exactly, including the reason they exist:
 *
 *  · `data-logo-variant` is LOAD-BEARING. lib/brand-theme.ts emits
 *    `img[data-logo-variant=…] { display: … !important }` so a themed org shows
 *    whichever variant is readable on ITS background regardless of page theme.
 *    Keep both attributes and both <img> tags.
 *  · the "black" variant is the one for LIGHT backgrounds (`dark:hidden`) and
 *    the "white" variant for dark ones — the ink colour is what the name
 *    describes, not the background.
 *
 * `alt` is empty by default: everywhere it is used today the mark sits inside a
 * control that already carries its own accessible name ("Open the Ripple
 * agent"), so a second announcement would just be noise.
 */
export function RippleMark({
  className,
  alt = "",
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/Profile-black.webp"
        alt={alt}
        data-logo-variant="dark"
        className={cn("h-6 w-6 dark:hidden", className)}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/Profile-white.webp"
        alt={alt}
        data-logo-variant="light"
        className={cn("hidden h-6 w-6 dark:block", className)}
      />
    </>
  );
}
