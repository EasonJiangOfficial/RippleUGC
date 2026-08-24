"use client";

import { UserAvatar } from "@/components/ui/UserAvatar";
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import type { CreatorLeaderboardEntry } from "@/components/leaderboard/shared";

/**
 * Visual-verification harness — AVATAR FALLBACK + LEADERBOARD "VIEW AS".
 *
 * Owner reports, 2026-08-24:
 *   1. "fix the profile pictures loading in" — a picture that fails to load
 *      painted the browser's broken-image glyph, while a member with NO
 *      picture in the same list showed a clean letter. The three states below
 *      (loads / 404s / absent) must all look deliberate and none may show a
 *      glyph.
 *   2. "view as should be in the card near your name not after the row
 *      finishes and added to the end" — the control sat OUTSIDE the row card,
 *      floating in the page gutter. Row 1 here is the tinted viewer row, where
 *      the detachment was most obvious; row 4 carries an absurdly long name to
 *      prove it truncates instead of pushing the control back out.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on boot,
 * so a "dark" screenshot taken that way is really a light one.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */

/** Resolves — a real 1x1 so the "loads" state is genuinely a loaded image. */
const GOOD =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#6b4ef5"/><circle cx="32" cy="24" r="11" fill="#ffffff" opacity="0.9"/><path d="M8 64c0-14 11-22 24-22s24 8 24 22z" fill="#ffffff" opacity="0.9"/></svg>',
  );

/**
 * The owner's ACTUAL failing value, not a synthetic one: a BARE storage key,
 * no leading slash, exactly as POST /api/user/avatar writes it into
 * `User.image`. The browser resolves it against the CURRENT ROUTE, asks for
 * /review/harness/avatar-fallback/avatars/<id>/profile.jpg, and gets a 404.
 *
 * Deliberately NOT a non-resolving hostname: DNS blackholes hang for seconds
 * before failing, which makes the fallback look absent in a screenshot when it
 * is really still in flight. A same-origin 404 fails immediately, which is also
 * what the real bug does.
 */
const DEAD = "avatars/8f2c1d/profile.jpg";

const LONG_NAME =
  "Quadri Oluwaseun Adebayo-Kolawole the Third of Ibadan";

const ROWS: CreatorLeaderboardEntry[] = [
  {
    creatorId: "c1",
    name: "amanyadhav05",
    image: GOOD,
    totalViews: 2_400_000,
    videoCount: 48,
    totalEarnings: 1250,
  },
  {
    creatorId: "c2",
    name: "Eason Jiang",
    image: DEAD,
    totalViews: 1_100_000,
    videoCount: 31,
    totalEarnings: 880,
  },
  {
    creatorId: "c3",
    name: "Christian Attaway",
    image: null,
    totalViews: 640_000,
    videoCount: 22,
    totalEarnings: 410,
  },
  {
    creatorId: "c4",
    name: LONG_NAME,
    image: null,
    totalViews: 310_000,
    videoCount: 12,
    totalEarnings: 190,
  },
  {
    creatorId: "c5",
    name: "User Generated Motion",
    image: DEAD,
    totalViews: 90_000,
    videoCount: 4,
    totalEarnings: 55,
  },
];

function State({
  label,
  note,
  children,
}: {
  label: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="flex h-20 items-center">{children}</div>
      <p className="text-sm font-semibold text-themed">{label}</p>
      <p className="max-w-[14rem] text-xs text-themed-muted">{note}</p>
    </div>
  );
}

export function AvatarFallbackHarness({ dark }: { dark: boolean }) {
  return (
    <div className={dark ? "dark" : undefined}>
      <div className="min-h-screen bg-[var(--background)] px-6 py-10">
        <div className="mx-auto flex max-w-4xl flex-col gap-12">
          <header>
            <h1 className="text-2xl font-bold text-themed">
              Avatar fallback + leaderboard &ldquo;View as&rdquo;
            </h1>
            <p className="mt-1 text-sm text-themed-muted">
              {dark ? "Dark" : "Light"} theme. None of the three states below
              may render a broken-image glyph.
            </p>
          </header>

          <section className="flex flex-col gap-5">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-themed-muted">
              The three avatar states
            </h2>
            <div className="flex flex-wrap items-start justify-around gap-8 rounded-xl border border-themed p-8">
              <State
                label="Picture loads"
                note="The stored image resolves and is shown."
              >
                <UserAvatar
                  image={GOOD}
                  name="amanyadhav05"
                  alt="amanyadhav05"
                  className="h-14 w-14 shrink-0 rounded-full"
                  fallbackClassName="text-xl"
                />
              </State>
              <State
                label="Picture 404s"
                note="Was the broken-image glyph. Now identical to the no-picture state."
              >
                <UserAvatar
                  image={DEAD}
                  name="Eason Jiang"
                  alt="Eason Jiang"
                  className="h-14 w-14 shrink-0 rounded-full"
                  fallbackClassName="text-xl"
                />
              </State>
              <State
                label="No picture at all"
                note="The state that always worked. The other two must match it or show the image."
              >
                <UserAvatar
                  image={null}
                  name="Christian Attaway"
                  className="h-14 w-14 shrink-0 rounded-full"
                  fallbackClassName="text-xl"
                />
              </State>
              <State
                label="No picture, no name"
                note="Never an empty plate."
              >
                <UserAvatar
                  image={null}
                  name={null}
                  className="h-14 w-14 shrink-0 rounded-full"
                  fallbackClassName="text-xl"
                />
              </State>
            </div>
          </section>

          {/* The TOP-5 CARD view of the same board. Its avatar was converted
              too, and its fallback keeps a per-rank hue (gold for #1, blue
              otherwise) that must survive the shared component's own default
              plate colour. */}
          <section className="flex flex-col gap-5">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-themed-muted">
              Top-5 cards — per-rank fallback hue
            </h2>
            <CreatorLeaderboard entries={ROWS} onViewAs={() => {}} />
          </section>

          <section className="flex flex-col gap-5">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-themed-muted">
              All-Time Leaderboard rows — &ldquo;View as&rdquo; inside the card
            </h2>
            <p className="text-xs text-themed-muted">
              Row 1 is the tinted viewer row (as in the owner's screenshot). Row 4 carries a 53-character name.
              The control must sit inside the card&apos;s padding on every row,
              and the tint must reach past it.
            </p>
            <div className="rounded-xl border border-themed p-3">
              <RankedCreatorRows
                entries={ROWS}
                metric="views"
                viewerCreatorId="c1"
                onSelect={() => {}}
                onViewAs={() => {}}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
