/**
 * Harness content shell — makes every `/review/harness/*` capture match the
 * shell an AUTHENTICATED production page actually renders inside.
 *
 * WHY THIS FILE EXISTS. Harness routes render with NO session (there is no
 * auth here, by design — see `e2e/visual/README.md`). `isShellLessRoute()` in
 * `lib/route-classification.ts` returns true whenever
 * `status === "unauthenticated"`, so `components/layout/AppLayout.tsx` takes
 * its shell-LESS branch — a bare `<main className="min-h-screen w-full">`
 * with no page gutter and no sidebar. Production, authenticated, takes the
 * other branch instead. Without this layout every capture got 32–48px more
 * content width than production at 390/768 and 240px+ more at 1280/1440,
 * which manufactured "defects" that do not exist in the product: a page that
 * correctly carries no `px-*` of its own (it inherits the gutter from
 * AppLayout) screenshots with its H1 flush at pixel column 0 and its header
 * controls clipped by the right edge.
 *
 * SOURCE OF TRUTH: `components/layout/AppLayout.tsx:354` — the inner content
 * wrapper of the authenticated branch. The class string below is a VERBATIM
 * copy of that line. If AppLayout's gutter changes, change it here too, or
 * every harness capture silently starts lying again.
 *
 * NOT reproduced here, on purpose: the 240px desktop sidebar rail
 * (`hidden lg:flex`, AppLayout.tsx:345-352) and its `lg:hidden` Sheet drawer.
 * Faking a rail would be a second copy of real chrome that can drift without
 * anything failing. The consequence is recorded in `e2e/visual/README.md`:
 * harness captures at >=1024 have the rail's width available to content that
 * production does not, so judge desktop widths against that, and never treat
 * a bare `<Sidebar />` mounted in a harness page as proof of AppLayout's
 * responsive shell.
 */
export default function HarnessShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
      {children}
    </div>
  );
}
