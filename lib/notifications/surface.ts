/**
 * lib/notifications/surface.ts — WHICH HAT IS THIS NOTIFICATION FOR.
 *
 * Owner, 2026-08-28: *"creators shouldnt be getting notificiaonts of editor
 * stuff"* — after signing into their CREATOR account and finding an "Editor
 * withdrawal request" ($266.50, pay by hand) in the bell.
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * Nothing was mis-addressed. `notifyAdminsInApp` (lib/notify-admins.ts) fans
 * an admin notification out to every `adminRole=ADMIN` USER ID, which is
 * correct — the owner must be told. The read side then queried
 * `where: { userId }` and nothing else, so every row that human owns showed up
 * on whatever surface they happened to have open. One person legitimately
 * wears three hats (creator/brand, editor, admin) and the inbox knew about
 * none of them.
 *
 * ═══ THE RULE ══════════════════════════════════════════════════════════════
 * A notification belongs to the surface its OWN LINK points into. A row whose
 * `linkUrl` is `/admin?tab=editors` has no business on the creator surface;
 * one pointing at `/editor/earnings` is the editor's. Everything else — and
 * every row with no link at all — is the ordinary creator/brand inbox, exactly
 * as it was.
 *
 * ⚠️ DELIBERATELY DERIVED FROM THE ROW, NOT FROM A TYPE TABLE. A hand-kept
 * `type → surface` map is one forgotten entry away from re-opening this exact
 * bug the next time someone adds an admin notification; the link is already
 * there, is already right, and is already on the rows written BEFORE this
 * change — so the owner's existing leaked row leaves the creator panel with no
 * backfill.
 *
 * ⛔ NOTHING IS DROPPED. This only decides WHERE a row is listed. The
 * withdrawal alert still reaches the owner on `/admin`, and its Discord ping
 * and its email (lib/editor/withdrawal-notify.ts) are untouched.
 *
 * PURE — no Prisma import, no `next/*` — so the client (which classifies the
 * PATHNAME it is rendered on with the very same function) and the three route
 * handlers cannot disagree about what a surface is.
 */

export const NOTIFICATION_SURFACES = [
  "admin",
  "editor",
  "va",
  "creator",
] as const;
export type NotificationSurface = (typeof NOTIFICATION_SURFACES)[number];

/**
 * The staff surfaces, and the path prefix that identifies each.
 *
 * ⚠️ Plain prefixes, matched against the first path segment ONLY (see
 * `firstSegment`), so `/editing` — the creator's editing board — is NOT the
 * editor surface. That distinction is load-bearing: `EDITOR_DEADLINE_MISSED`
 * links to `/editing` and is addressed to the CREATOR whose editor missed the
 * deadline.
 *
 * `va` WAS MISSING HERE. Every `/va` row (today `VA_VIDEO_SCHEDULED` — see
 * lib/notification-service.ts) fell through to the creator branch, so a VA's
 * work items landed in the CREATOR bell of anyone wearing both hats: exactly
 * the class of leak this file was written to close for editors. The VA
 * workspace is served under `/va`, so the bell mounted there now asks for its
 * own surface too.
 */
const STAFF_SEGMENTS: Readonly<Record<string, NotificationSurface>> = {
  admin: "admin",
  editor: "editor",
  va: "va",
};

/** First path segment of an app path or link, lowercased, query/hash stripped. */
function firstSegment(pathOrLink: string): string {
  const path = pathOrLink.split(/[?#]/, 1)[0] ?? "";
  return (path.split("/").find((s) => s.length > 0) ?? "").toLowerCase();
}

/**
 * The surface an app path — or a notification `linkUrl` — belongs to.
 * Anything unrecognised (and a null/empty link) is the creator surface, which
 * keeps every notification that is not explicitly staff-facing exactly where
 * it has always been.
 */
export function notificationSurfaceFor(
  pathOrLink: string | null | undefined,
): NotificationSurface {
  if (!pathOrLink) return "creator";
  return STAFF_SEGMENTS[firstSegment(pathOrLink)] ?? "creator";
}

/** Narrow an untrusted `?surface=` param; anything else falls back to creator. */
export function parseNotificationSurface(raw: string | null): NotificationSurface {
  return (NOTIFICATION_SURFACES as readonly string[]).includes(raw ?? "")
    ? (raw as NotificationSurface)
    : "creator";
}

/**
 * The three shapes a link into `/<segment>` can take — the segment alone, a
 * deeper path, or the segment with a query string (`/admin?tab=editors`, the
 * withdrawal alert's own link). Matched this way rather than as a bare
 * `startsWith("/editor")` so the boundary is a real path segment and the SQL
 * agrees exactly with `firstSegment` above.
 */
function segmentFilters(segment: string) {
  return [
    { linkUrl: `/${segment}` },
    { linkUrl: { startsWith: `/${segment}/` } },
    { linkUrl: { startsWith: `/${segment}?` } },
  ];
}

/**
 * The Prisma `where` fragment that keeps a query on ONE surface. Spread
 * alongside `userId` — it never widens the recipient scope, only narrows it.
 *
 * ⚠️ THE CREATOR BRANCH LISTS `linkUrl: null` EXPLICITLY. Prisma's `NOT` on a
 * string filter does not match NULL rows, so a bare negation would have hidden
 * every link-less notification from the creator inbox — a far bigger loss than
 * the leak being fixed.
 *
 * ⚠️ THE VA SURFACE IS A SUPERSET; admin AND editor ARE NOT. A confined VA has
 * NO creator surface to fall back on — middleware keeps them inside `/va` — so
 * a strict `/va`-only filter would put every link-less row, and every ordinary
 * row addressed to them personally, somewhere they can never open. An admin
 * and an editor both still have the creator app to read those on, so those two
 * stay strict.
 *
 * The cost is borne only by a HYBRID VA (a VA who is also a creator): their
 * creator rows appear in the VA bell as well. Separating those needs the
 * request to know whether the viewer holds a creator identity at all, which is
 * a server-side question this deliberately pure module cannot answer.
 */
export function notificationSurfaceWhere(surface: NotificationSurface) {
  const creatorBranch = [
    { linkUrl: null },
    {
      AND: Object.keys(STAFF_SEGMENTS).flatMap((segment) =>
        segmentFilters(segment).map((f) => ({ NOT: f })),
      ),
    },
  ];
  if (surface === "creator") return { OR: creatorBranch };
  if (surface === "va") {
    return { OR: [...segmentFilters("va"), ...creatorBranch] };
  }
  return { OR: segmentFilters(surface) };
}
