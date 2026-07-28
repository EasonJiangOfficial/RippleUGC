import { notFound } from "next/navigation";
import Link from "next/link";

/**
 * Index of the visual-verification harness surfaces. See
 * `e2e/visual/README.md` for the full explanation and capture command.
 * Gated out of production builds (this whole route only renders under
 * `next dev` — see the sibling harness pages for why).
 */
export default function HarnessIndex() {
  if (process.env.NODE_ENV === "production") notFound();

  const pages = [
    {
      href: "/review/harness/popular-creator-panel",
      label: "Admin popular-creator panel — row states",
    },
    {
      href: "/review/harness/popular-creator-card",
      label: "PopularCreatorCard — ref: placeholder-creator fix",
    },
    {
      href: "/review/harness/pay-flat-rate",
      label: "Shared pay-structure form — flat-rate lane",
    },
    {
      href: "/review/harness/inspiration-picker-tabs",
      label: "Inspiration picker — four-tab row (with campaign)",
    },
    {
      href: "/review/harness/inspiration-picker-tabs-no-campaign",
      label: "Inspiration picker — three-tab row (no campaign)",
    },
    {
      href: "/review/harness/inline-video-player",
      label: "InlineVideoPlayer — preparing / failed / unsupported shells",
    },
    {
      href: "/review/harness/account-reconnect-banner",
      label:
        "AccountReconnectBanner — identity checkpoint vs. reconnect classes",
    },
    {
      href: "/review/harness/trending-now",
      label: "Trending Now — full feed (paginated)",
    },
    {
      href: "/review/harness/trending-now-thin",
      label: "Trending Now — thin feed (Daily range, one page)",
    },
    {
      href: "/review/harness/trending-now-empty",
      label: "Trending Now — empty state (no popular-creator posts in range)",
    },
    {
      href: "/review/harness/lesson-finish-footer",
      label:
        "Lesson Finish — beside the title, disabled+tooltip, gate, unlock, and write-failure states",
    },
    {
      href: "/review/harness/public-review?state=pending",
      label: "Public review page — awaiting a decision (Approve / Deny)",
    },
    {
      href: "/review/harness/public-review?state=already-published",
      label: "Public review page — already live (honest status, no buttons)",
    },
    {
      href: "/review/harness/public-review?state=revoked",
      label: "Public review page — revoked link",
    },
    {
      href: "/review/harness/review-link-share",
      label: "Brand review link — slide-out + post-card share affordance",
    },
    {
      href: "/review/harness/alert-groups",
      label: "Admin alert feed — grouped rows, drill-down, empty state",
    },
    {
      href: "/review/harness/creator-identity-cards",
      label: "Creator card identity — displayName null vs populated",
    },
    {
      href: "/review/harness/campaign-account-status",
      label:
        "Campaign vs accounts page — expired-account label agreement",
    },
    {
      href: "/review/harness/error-boundaries?variant=normal",
      label:
        "Segment error boundaries (#57) — /finances, /campaigns/[id], /posts/create, /brand/payments",
    },
    {
      href: "/review/harness/error-boundaries?variant=chunk",
      label: "Segment error boundaries (#57) — chunk-load / new-version variant",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=stored-script",
      label: "AddToPlannerSlideout — script under post details (stored script)",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=no-script",
      label: "AddToPlannerSlideout — no stored script (transcribe button)",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=long-script",
      label: "AddToPlannerSlideout — long (~20-line) script",
    },
    {
      href: "/review/harness/ask-panel-contextual",
      label:
        "Ask console — contextual suggestion chips (campaign + niche mix, long name)",
    },
    {
      href: "/review/harness/ask-panel-general-fallback",
      label: "Ask console — general-only suggestion chips (no campaigns/niches)",
    },
  ];

  return (
    <div className="max-w-xl mx-auto p-6 space-y-4">
      <h1 className="text-lg font-semibold text-themed">
        Visual-verification harness
      </h1>
      <p className="text-xs text-themed/50">
        Dev-only fixture surfaces for visually verifying auth-gated UI. See{" "}
        <code>e2e/visual/README.md</code>.
      </p>
      <ul className="space-y-2">
        {pages.map((p) => (
          <li key={p.href}>
            <Link
              href={p.href}
              className="text-sm text-blue-500 hover:text-blue-400 underline"
            >
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
