import { RippleLoader } from "@/components/shadcn/ripple-loader";

// Root Suspense fallback — the FIRST thing painted on any navigation while
// the server segment streams in, before the client bundle hydrates. This
// used to be a hand-rolled blue-arc spinner, which then got replaced a
// moment later by the RippleLoader on pages that had one — two different
// loading experiences chained back to back. Now there is exactly one: this
// IS the RippleLoader, full-screen.
export default function Loading() {
  return <RippleLoader variant="drop" />;
}
