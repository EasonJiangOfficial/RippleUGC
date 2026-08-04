/**
 * Storage-object key normalisation for OWNERSHIP checks.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * `GET /api/videos/serve?path=…` is the only place in the codebase where the
 * `<userId>/…` storage-key convention is treated as an AUTHORIZATION boundary.
 * It used to enforce that boundary with `path.startsWith(`${userId}/`)` on the
 * RAW, caller-supplied string, and then handed the same raw string to
 * `getPublicUrl`. That is not an ownership proof, because the two ends of the
 * pipeline disagree about what the string means:
 *
 *   - `encodeObjectPath` (lib/storage-url.ts) maps each `/`-separated segment
 *     through `encodeURIComponent`, and `.` is an UNRESERVED character — so a
 *     `..` segment survives encoding completely untouched.
 *   - `fetch()` then parses the result with the WHATWG URL parser, which
 *     COLLAPSES dot segments as part of normalising the path.
 *
 * So `"<myId>/../<victimId>/clip.mp4"` passes a `startsWith("<myId>/")` test and
 * is fetched as `"<victimId>/clip.mp4"`. The traversal defeats the check before
 * the URL ever leaves the process — no upstream storage misconfiguration
 * required.
 *
 * The fix is the ordinary one for this defect class: NORMALISE, THEN COMPARE.
 * A prefix match against an unnormalised path is never an ownership proof.
 *
 * (Today the media bucket still carries an unconditional public-read grant to
 * `Principal: "*"` — see lib/storage-url.ts — so the same object is already
 * anonymously reachable from the CDN and the marginal exposure is nil. This
 * becomes a real tenant-isolation hole the instant the planned bucket lockdown
 * lands, which is exactly why it is fixed now rather than after.)
 */

/**
 * Splits a storage key into segments, refusing anything that is not a plain,
 * already-normal relative key. Returns `null` when the key must not be trusted.
 *
 * Rejected (each of these is a way the string could mean one thing to our
 * prefix check and another to the URL parser downstream):
 *   - `..` or `.` segments      — traversal / no-op segments the URL parser collapses
 *   - empty segments            — a leading `/`, a trailing `/`, or a `//` run
 *   - backslashes               — normalised to `/` by some clients and proxies
 *   - NUL / control characters  — never legitimate in a key we generated
 *   - a scheme or authority     — `http://…`, `//host/…` (also caught as empty segment)
 */
export function normalizeStorageObjectKey(path: string): string[] | null {
  if (path.length === 0) return null;
  if (path.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  // A scheme (`https:`, `s3:`) makes this an absolute reference, not a key.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return null;

  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0) return null;
    if (segment === "." || segment === "..") return null;
  }
  return segments;
}

/**
 * True when `path` is a well-formed storage key whose FIRST segment is exactly
 * `userId` — i.e. the caller provably owns it.
 *
 * Segment equality, never `startsWith`: `"<userId>x/clip.mp4"` shares the id as
 * a raw string prefix but is a different owner.
 */
export function storageKeyIsOwnedBy(path: string, userId: string): boolean {
  if (!userId) return false;
  const segments = normalizeStorageObjectKey(path);
  if (segments === null) return false;
  // A bare `"<userId>"` with no object after it is not a video key either.
  if (segments.length < 2) return false;
  return segments[0] === userId;
}
