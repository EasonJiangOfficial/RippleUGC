/**
 * lib/community/opportunities/cursor.ts — opaque keyset cursor for the
 * Opportunities + application queues (plan §3, CR-12).
 *
 * Strict keyset pagination on `(createdAt DESC, id DESC)` — the id tie-breaks
 * identical `createdAt` so a page boundary is deterministic even when many rows
 * share a timestamp, and insertions between page reads never duplicate/skip.
 * The cursor is opaque to the client: base64url-encoded JSON `{createdAt, id}`.
 * Mirrors the codec idiom in lib/inspiration/videos-list.ts.
 *
 * `decodeKeysetCursor` returns `null` on ANY malformed / oversized input — the
 * route maps that to 400 `invalid_query` rather than trusting attacker input.
 */
export const PAGE_SIZE = 30;

/** Max accepted length of a raw cursor token (zod also caps at 200). */
const MAX_CURSOR_LEN = 200;

export interface KeysetCursor {
  createdAt: string; // ISO-8601
  id: string;
}

export function encodeKeysetCursor(row: {
  createdAt: Date;
  id: string;
}): string {
  const payload: KeysetCursor = {
    createdAt: row.createdAt.toISOString(),
    id: row.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeKeysetCursor(
  token: string | null | undefined,
): KeysetCursor | null {
  if (!token || token.length > MAX_CURSOR_LEN) return null;
  try {
    const json = Buffer.from(token, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as KeysetCursor).createdAt !== "string" ||
      typeof (parsed as KeysetCursor).id !== "string"
    ) {
      return null;
    }
    const c = parsed as KeysetCursor;
    if (Number.isNaN(new Date(c.createdAt).getTime())) return null;
    return { createdAt: c.createdAt, id: c.id };
  } catch {
    return null;
  }
}

/** Prisma `orderBy` for the keyset — always createdAt DESC, id DESC. */
export const KEYSET_ORDER_BY = [
  { createdAt: "desc" as const },
  { id: "desc" as const },
];

/**
 * The strict-less-than WHERE fragment for a decoded cursor under
 * `(createdAt DESC, id DESC)`: rows strictly OLDER than the cursor point, with
 * the id tie-break at an identical timestamp. Returns `undefined` for the first
 * page (no cursor) so the caller can spread it into an `AND`/`where` safely.
 */
export function keysetWhere(
  cursor: KeysetCursor | null,
):
  | {
      OR: [
        { createdAt: { lt: Date } },
        { createdAt: Date; id: { lt: string } },
      ];
    }
  | undefined {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return {
    OR: [
      { createdAt: { lt: createdAt } },
      { createdAt, id: { lt: cursor.id } },
    ],
  };
}

/**
 * Slice a `take: PAGE_SIZE + 1` fetch into the page + the next cursor. When the
 * fetch returned the extra row there IS a next page; its cursor points at the
 * LAST row actually returned to the client.
 */
export function paginate<T extends { createdAt: Date; id: string }>(
  rows: T[],
  pageSize: number = PAGE_SIZE,
): { page: T[]; nextCursor: string | null } {
  if (rows.length <= pageSize) {
    return { page: rows, nextCursor: null };
  }
  const page = rows.slice(0, pageSize);
  const last = page[page.length - 1];
  return { page, nextCursor: encodeKeysetCursor(last) };
}
