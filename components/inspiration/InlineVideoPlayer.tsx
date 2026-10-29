"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { RefreshCw, ArrowUpRight } from "lucide-react";

/** The inspiration play route's `source` values. */
export type InlineVideoSource = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";

interface InlineVideoPlayerCommonProps {
  readonly posterUrl: string | null;
  readonly platform: string;
  /**
   * Original platform post URL — rendered as an "Open on <Platform>" fallback
   * link ONLY in the unavailable state below. Optional: a caller that omits
   * it simply gets no fallback link (no URL is ever invented here).
   */
  readonly postUrl?: string;
  /**
   * How long to keep polling while the server answers `preparing`, in ms.
   * Omitted: the inspiration default (MAX_POLLS on POLL_SCHEDULE_MS, ~58s).
   * Given: the ramp continues to 5s steps ({@link EXTENDED_POLL_SCHEDULE_MS})
   * and polling stops at the last poll that fits. The coach slideout passes
   * {@link COACH_PREPARING_WAIT_MS}: a member's first play waits on a mirror
   * job that can queue behind other work (owner 2026-10-29).
   */
  readonly preparingWaitMs?: number;
}

/**
 * Either an inspiration row (`id` + `source`, played through
 * /api/inspiration/video/[id]/play) or an explicit `playUrl` — a route that
 * speaks the SAME probe contract (`?probe=1` -> 200 `{state, reason, url?}`,
 * bare -> 302 / 202 / 501 / 503). The coach post slideout passes
 * /api/org/members/[creatorId]/posts/[postId]/play?orgKind=… (owner,
 * 2026-10-24: "I should be able to play these videos on ripple"). `playUrl`
 * replaces BOTH derived URLs (the probe and the <video> fallback src); the
 * state machine, `isSafePlaybackUrl` and the polling are unchanged.
 */
export type InlineVideoPlayerProps = InlineVideoPlayerCommonProps &
  (
    | { readonly id: string; readonly source: InlineVideoSource; readonly playUrl?: undefined }
    | { readonly playUrl: string; readonly id?: string; readonly source?: InlineVideoSource }
  );

/** Append one `k=v` query pair, with `?` or `&` as the URL needs. */
function withQuery(url: string, pair: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${pair}`;
}

/**
 * Whether a tile for this platform can play INLINE via InlineVideoPlayer
 * (open the on-RippleUGC slide-out) vs. must still link out to the original
 * platform. TRUE for INSTAGRAM and TIKTOK — TikTok inspiration videos are now
 * downloaded on first play and mirrored to our own storage (see this file's
 * module doc + `lib/inspiration/video-mirror.ts`), so a TikTok tile reaching
 * this player is no longer a guaranteed dead end. FALSE for YOUTUBE (no
 * scraper in this codebase ever captures playable media for it — see the
 * `no-playable-media-for-*` server reason below) and for any unknown/absent
 * platform value (fails toward the safe external link, never toward a dead
 * panel). `PopularCreatorCard.tsx` and `TrendingFormatCard.tsx` both import
 * this instead of re-deriving their own platform list, so the two tile
 * surfaces and the player itself can never drift out of sync on which
 * platforms are considered playable.
 */
export function canPlayInline(platform: string): boolean {
  const p = platform.toUpperCase();
  return p === "INSTAGRAM" || p === "TIKTOK";
}

/** Display name for the "Open on <platform>" fallback link and message copy. */
function platformLabel(platform: string): string {
  switch (platform.toUpperCase()) {
    case "INSTAGRAM":
      return "Instagram";
    case "TIKTOK":
      return "TikTok";
    case "YOUTUBE":
      return "YouTube";
    case "FACEBOOK":
      return "Facebook";
    default:
      return platform || "the source";
  }
}

/** The server's `?probe=1` answer shape — see the play route's module doc:
 *  GET /api/inspiration/video/[id]/play?source=<S>&probe=1 -> 200 JSON
 *  ALWAYS, never a redirect: `{ state, reason? }`. The SAME url WITHOUT
 *  `probe=1` is what the <video> below points at once `state === "playable"`:
 *  it 302-redirects to real bytes, or answers a non-2xx status. */
type ProbeState = "playable" | "preparing" | "unavailable" | "unsupported";

interface ProbeResult {
  state: ProbeState;
  reason?: string;
  /** Present only when `state === "playable"` — the already-resolved playable
   *  URL, so the <video> does not have to make a second round trip through the
   *  play route just to be 302'd to it. Optional on purpose: a response without
   *  it (an older deployment, or any future state that withholds it) falls back
   *  to the redirecting route URL, which still works. */
  url?: string;
}

/**
 * What THIS component renders — a superset of `ProbeState`. "probing" covers
 * the brief window before the first probe answer lands (there is no server
 * concept of this — it's the client's own "haven't heard back yet" state).
 * "playing" and "unavailable" fold the server's "playable" / "unavailable" /
 * "unsupported" (plus locally-detected terminal conditions: a poll that timed
 * out, a probe request that itself failed, a <video> playback error after a
 * "playable" answer) into the two states that actually have distinct UI —
 * the difference between "unavailable" and "unsupported" only matters for
 * whether Retry is offered (see `isPermanentlyUnsupported` below), not for
 * which shell renders.
 */
type PlayerState = "probing" | "preparing" | "playing" | "unavailable";

/**
 * Poll cadence for the "preparing" (TikTok mirror-in-progress) state — see
 * this component's module doc, C5 in the play-route contract.
 *
 * RAMPED, not flat. This used to be a constant 3000 ms, which meant the player
 * learned the mirror was ready an average of 1.5 s (and up to 3.4 s) after the
 * video was ALREADY PLAYABLE — pure dead spinner appended to every cold play.
 * That is expensive precisely where the distribution is densest: production
 * mirror jobs finish at a p50 of ~6 s and the fastest finish in ~3.5 s, so the
 * first few seconds are where an answer is most likely to be waiting.
 *
 * The gap for poll N is `POLL_SCHEDULE_MS[N-1]`, falling back to the last entry
 * once the ramp is exhausted. Cheap: the probe path is a DB read plus a presign
 * and never touches RapidAPI for TikTok, and the probe rate-limit bucket is
 * already 240/min (play route) specifically to absorb polling — 23 polls a
 * minute sits an order of magnitude under it.
 */
const POLL_SCHEDULE_MS = [600, 900, 1200, 1800, 2400, 3000] as const;

/** Gap before poll number `n` (1-indexed: the delay AFTER the nth response). */
function pollDelayMs(n: number, schedule: readonly number[] = POLL_SCHEDULE_MS): number {
  return schedule[Math.min(n, schedule.length) - 1];
}

/**
 * Ceiling before giving up with a retryable "preparing-timeout" instead of
 * spinning forever. 23 polls across the ramp above sums to 57.9 s of wall
 * clock — deliberately the SAME ~58 s ceiling the old 20 × 3000 ms gave, so
 * the ramp buys responsiveness without shortening how long we are willing to
 * wait. (The user-facing promise has always been "about a minute".)
 */
const MAX_POLLS = 23;

/** The longer ramp a caller's `preparingWaitMs` opts into: the default ramp, then 4s, then 5s steps. */
export const EXTENDED_POLL_SCHEDULE_MS = [600, 900, 1200, 1800, 2400, 3000, 4000, 5000] as const;

/** The coach slideout's preparing wait: about three minutes. */
export const COACH_PREPARING_WAIT_MS = 180_000;

/**
 * The poll plan: which gaps, and after how many `preparing` answers to stop.
 * With a budget, the last poll is the one whose cumulative gaps still fit in
 * it (180s -> 41 polls over 178.9s).
 */
export function preparingPollPlan(waitMs?: number): { schedule: readonly number[]; maxPolls: number } {
  if (waitMs === undefined) return { schedule: POLL_SCHEDULE_MS, maxPolls: MAX_POLLS };
  const schedule = EXTENDED_POLL_SCHEDULE_MS;
  let elapsed = 0;
  let polls = 1;
  for (;;) {
    const gap = schedule[Math.min(polls, schedule.length) - 1];
    if (elapsed + gap > waitMs) break;
    elapsed += gap;
    polls += 1;
  }
  return { schedule, maxPolls: polls };
}

/**
 * How many `preparing` responses to absorb before the "Open on <platform>"
 * escape hatch appears ALONGSIDE the spinner, rather than only after the poll
 * ceiling above is reached.
 *
 * The ceiling is correct and stays where it is — production mirror jobs finish
 * at a p50 of ~6 s, so shortening the wait would abandon the majority of plays
 * that were about to succeed. The defect was never the ceiling's length, it was
 * that the whole 57.9 s was a DEAD END with no way out: the user's only options
 * were to keep staring at "Preparing this video…" or to close the panel, even
 * though `postUrl` — a working link to the very video they clicked — was known
 * the entire time and was rendered only in the terminal shell.
 *
 * 8 polls is 12.9 s of wall clock on the ramp in POLL_SCHEDULE_MS: past twice
 * the p50, so a healthy mirror is already playing and the link never flashes up
 * during a normal cold play, but roughly a fifth of the way into the ceiling,
 * so a mirror that is never coming (no worker draining the queue — see the
 * `preparing-timeout` copy) stops holding the reader hostage for a full minute.
 *
 * The link is ADDITIVE: the poll continues on its normal schedule behind it and
 * still promotes to `playing` the moment the mirror lands. Offering the escape
 * hatch never cancels the wait.
 */
const PREPARING_ESCAPE_HATCH_POLLS = 8;

/**
 * Hard ceiling on ONE probe request.
 *
 * Without it the `probing` state is unbounded: `fetch` has no default timeout,
 * so a play route that hangs (a stalled DB read, a wedged presign, a proxy that
 * accepts the connection and never answers) leaves this component spinning with
 * no Retry and no way out for as long as the tab stays open. Every OTHER state
 * in this machine is already bounded — `preparing` by MAX_POLLS, `playing` by
 * the <video> error handler — so this was the last unbounded one. 10s is far
 * above the route's real p99 (a DB read plus, at worst, one presign) and well
 * below a user's patience for a dead panel.
 *
 * The abort lands in the same retryable `unavailable` state a network failure
 * does, which is what guarantees words + a Retry button rather than a spinner.
 */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * Whether a probe-supplied `url` is safe to hand to `<video src>`.
 *
 * The play route only ever returns a presigned S3 GET or an allowlisted CDN
 * URL, so in practice this always passes — but the value crosses the network as
 * JSON and lands directly in a live subresource, which is exactly the shape
 * that deserves a scheme check rather than trust. Anything that isn't an
 * absolute http(s) URL falls back to the route URL, which cannot be anything
 * other than our own origin.
 */
function isSafePlaybackUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Whether Retry can ever succeed, given the last known state/reason reported
 * by (or synthesized on behalf of) the server. ONLY the server's
 * "unsupported" state (today: YouTube — no playable-media resolution path
 * exists anywhere in this codebase, see the `no-playable-media-for-*` reason
 * family in `lib/inspiration/media-proxy.ts`) is a guaranteed, zero-chance
 * no-op: re-probing would be refused the exact same way every time before any
 * work is attempted. Every other terminal reason — a failed TikTok mirror
 * fetch, a poll that timed out, a raw network/probe-request failure, a
 * transient Instagram hiccup, a <video> playback error — is at least
 * plausibly recoverable on a fresh request, so Retry stays offered for those.
 *
 * This is intentionally driven off the SERVER's reported state/reason rather
 * than a hardcoded platform list: the previous version of this predicate
 * (`platform !== "INSTAGRAM"`) duplicated the server's platform gate by hand,
 * and broke the moment TikTok mirroring shipped and TikTok stopped being
 * permanently unsupported. `reason` is checked as defense-in-depth alongside
 * `state`, since it's the more granular signal the play route documents (C4).
 */
function isPermanentlyUnsupported(state: ProbeState | null, reason: string | undefined): boolean {
  if (state === "unsupported") return true;
  return !!reason && reason.startsWith("no-playable-media-for-");
}

/** Terminal (failed/unsupported) state copy — one honest, state-specific
 *  message per reason. TikTok must NEVER again show the old blanket
 *  "TikTok playback isn't available on RippleUGC yet." dead end.
 *
 *  `tiktok-mirror-failed` NEVER asserts deletion. The play route reports it
 *  once `shouldEnqueueVideoMirror` sees a prior mirror attempt failed and the
 *  24h cooldown (`MIRROR_FAILURE_COOLDOWN_MS`) hasn't elapsed yet — it does
 *  NOT distinguish which of `VideoMirrorFailureReason`
 *  (lib/inspiration/video-mirror.ts) caused that attempt to fail. As of
 *  2026-07-25 TikTok mirroring is RapidAPI-only (an owner ruling removed the
 *  yt-dlp fallback and the "deleted post vs IP block" extractor-message
 *  ambiguity that used to live behind it): the real causes today are a
 *  tiktok-api23 resolve failure (post gone, RapidAPI error, budget
 *  exhausted — see `resolveTikTokPlayableUrl`) or the resolved CDN fetch/
 *  upload itself failing. None of that is a safe basis for "deleted or made
 *  private", so this copy never claims it. Asserting deletion here was
 *  flatly wrong for the most common real failure and is never repeated. */
function unavailableMessage(platform: string, reason: string | undefined): string {
  if (reason === "tiktok-mirror-failed") {
    return "This TikTok couldn't be downloaded right now. It may be temporary, so try again in a bit.";
  }
  if (reason === "preparing-timeout") {
    // NEVER "check back in a minute" again. That copy PROMISED the mirror was
    // still coming, and the promise only holds when a worker is actually
    // draining `inspiration-video-mirror`. Measured in production 2026-08:
    // 4,603 TrendVideo rows, 1,453 with a mirror key, and NO row whose
    // `videoMirrorAttemptedAt` moved in the preceding 7 days. Note what that
    // column means (see prisma/schema.prisma): it is stamped ONLY when a live
    // mirror attempt FAILS, so "zero" there means no job reached a worker and
    // failed — i.e. the queue was very likely not being consumed at all. For
    // every row the poll gave up on, "check back" was therefore advice that
    // could not come true, and it steered the reader AWAY from the "Open on
    // <platform>" link sitting directly underneath it. This states only what
    // is known (we ran out of time) and lets the Retry button and the fallback
    // link below be the actions.
    return "We couldn't finish preparing this video in time.";
  }
  if (reason === "probe-timeout") {
    return "This is taking longer than expected. Try again.";
  }
  if (reason && reason.startsWith("no-playable-media-for-")) {
    return `${platformLabel(platform)} playback isn't available on RippleUGC yet.`;
  }
  return "Playback isn't available for this video right now.";
}

/**
 * Secondary "preparing" line — honest about WHY it's slow, only when we
 * actually know (the TikTok-mirror-in-progress reason); a generic line
 * otherwise rather than inventing a platform-specific claim.
 *
 * THIS COPY NO LONGER SAYS "this only happens once", and must not say it again.
 * The sentence was true per video and false as a promise to the reader: only 15
 * of 3,653 TikTok inspiration rows were mirrored when this was measured
 * (2026-07-26 — 0.4%), so a person browsing the feed hits an unmirrored video
 * on very nearly every click. "Only happens once" invites them to read the wait
 * as a one-off toll they have already paid; in reality it recurs per video,
 * essentially every time. It was also, for a third of attempts, a wait that
 * ended in a failure panel rather than a video.
 *
 * "First plays take a few seconds" is the honest version: it sets the same
 * expectation, names the real cost, and — because it is plural and general —
 * never implies the user has finished paying it.
 */
function preparingSecondaryMessage(reason: string | undefined): string {
  if (reason === "tiktok-mirror-pending") {
    return "Downloading it from TikTok. First plays take a few seconds.";
  }
  return "This only takes a moment.";
}

/**
 * Inline, on-RippleUGC playback for a trending/popular inspiration video —
 * the owner's explicit ask: "the video should be playable on RippleUGC ...
 * you shouldn't have to go to Instagram or TikTok to watch it. There
 * shouldn't be a button to do that. why isn't this available for trending
 * posts, I don't care what the source is you just need to download it and
 * display it on Ripple." TikTok inspiration videos are now downloaded (lazily
 * mirrored to our own storage on first play, see `lib/inspiration/
 * video-mirror.ts`) rather than links out — see `canPlayInline` above.
 *
 * That "plays here" holds for the WORKING player: no link ever renders
 * alongside a video that's actually playing, for any platform.
 *
 * It does NOT hold for a playback FAILURE, which is never a dead end
 * (owner's direct question: "for the retry button is it rescraping when I
 * hit retry?" — the answer depends entirely on the reported reason, see
 * `isPermanentlyUnsupported`'s doc comment above). Genuinely-unsupported
 * platforms (YouTube today) withhold Retry; everything else offers it.
 *
 * STATE MACHINE (probe-driven, never relies on a <video>'s opaque `error`
 * event to distinguish failure modes — see C4/C5 in the play-route contract):
 *
 *   probing -> preparing (polling, TikTok mirror fetch in progress)
 *           -> playing (mount <video src={playUrl}>)
 *           -> unavailable (terminal: mirror failed, poll timed out,
 *              network/probe failure, or server-reported unsupported)
 *
 * On mount (and whenever `id`, `source`, `playUrl` or a manual Retry
 * changes), this fetches `?probe=1` against the play route (`playUrl` when
 * given, else the inspiration route). A "preparing" answer polls again
 * on the RAMPED cadence in `POLL_SCHEDULE_MS` (fast while an answer is most
 * likely, settling to 3 s) up to `MAX_POLLS` times before giving up with a
 * retryable "preparing-timeout". A "playable" answer mounts a real <video>
 * pointed at the `url` the probe already resolved — falling back to the same
 * route url without `probe=1`, which redirects to those same bytes, whenever
 * the server does not supply one. Both "unavailable" and "unsupported" server
 * states land in the same degraded shell below; `isPermanentlyUnsupported`
 * decides whether that shell offers Retry.
 *
 * A manual Retry additionally sends `retry=1` on its FIRST probe, which asks
 * the play route to override the 24h mirror-failure cooldown once. Before that
 * existed, Retry on a `tiktok-mirror-failed` panel re-rendered the identical
 * panel for a full day — a button that could not do the thing it named.
 *
 * EVERY state is bounded and captioned, which is a hard requirement rather than
 * a nicety: `probing` by `PROBE_TIMEOUT_MS` on each request, `preparing` by
 * `MAX_POLLS`, `playing` by the <video> error handler. There is no path through
 * this machine that renders a wordless spinner that never resolves — a hung
 * route degrades to the retryable unavailable shell like any other failure.
 *
 * Both terminal cases render poster + a short, honest, state-aware message +
 * (when retryable) a Retry button + (when `postUrl` was supplied) an
 * "Open on <Platform>" fallback link — the same escape hatch this component
 * has always offered once the tile itself stopped being a working `<a>`.
 */
export function InlineVideoPlayer({
  id,
  source,
  posterUrl,
  platform,
  postUrl,
  playUrl: explicitPlayUrl,
  preparingWaitMs,
}: InlineVideoPlayerProps) {
  // The bare (non-probe) play URL: the caller's, else the inspiration route's.
  const routePlayUrl =
    explicitPlayUrl ??
    `/api/inspiration/video/${encodeURIComponent(id ?? "")}/play?source=${source}`;
  const [playerState, setPlayerState] = useState<PlayerState>("probing");
  const [probeState, setProbeState] = useState<ProbeState | null>(null);
  const [reason, setReason] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  /** How many `preparing` answers this attempt has seen. Drives ONLY the
   *  escape-hatch reveal below — the poll ceiling itself is enforced by the
   *  effect's own local counter, which must not depend on a re-render. */
  const [polls, setPolls] = useState(0);
  /** The URL the probe already resolved, when it supplied one. Null means
   *  "fall back to the redirecting route URL". */
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);

  // `id`/`source` can change on a live component (the slide-out is keyed by
  // video id, but guard here too rather than relying solely on the parent to
  // remount). Reset to a fresh probing state DURING render — React's
  // documented "adjust state when a prop changes" pattern — so a stale
  // unavailable/playing shell from the PREVIOUS video never lingers behind
  // the new one, even for one paint. Mirrors InspirationThumb's src-change
  // reset (see components/inspiration/InspirationThumb.tsx).
  const [prevKey, setPrevKey] = useState(`${explicitPlayUrl ?? id}:${source}`);
  const key = `${explicitPlayUrl ?? id}:${source}`;
  if (key !== prevKey) {
    setPrevKey(key);
    setPlayerState("probing");
    setProbeState(null);
    setReason(undefined);
    setAttempt(0);
    setPolls(0);
    setResolvedUrl(null);
  }

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pollsSoFar = 0;
    const plan = preparingPollPlan(preparingWaitMs);

    const probeUrl = withQuery(routePlayUrl, "probe=1");
    // A manual Retry (`attempt > 0`) asks the server to override the 24h mirror
    // failure cooldown ONCE — see the play route's `retry=1` branch. Only the
    // FIRST probe of the retry carries it; the polls that follow are ordinary
    // status checks and must not each re-force a new job.
    const firstProbeUrl = attempt > 0 ? `${probeUrl}&retry=1` : probeUrl;

    async function probeOnce(url: string) {
      let result: ProbeResult;
      try {
        const res = await fetch(url, {
          cache: "no-store",
          // Bounds BOTH the response headers and the body read — the signal
          // stays live until the body is consumed, so a route that answers
          // headers and then stalls on the JSON is aborted too.
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (cancelled) return;
        if (!res.ok) {
          // The probe endpoint itself failing (5xx) carries no server-
          // asserted reason — treat it as transient, never as a permanent
          // "unsupported" verdict the server never actually gave.
          setPlayerState("unavailable");
          setProbeState(null);
          setReason("probe-request-failed");
          return;
        }
        result = (await res.json()) as ProbeResult;
      } catch (err) {
        if (cancelled) return;
        // Either the fetch rejected outright (network failure) or it blew past
        // PROBE_TIMEOUT_MS and AbortSignal.timeout killed it. Both are
        // genuinely retryable, and both MUST land somewhere that renders words
        // and a Retry button — a hung route is otherwise a silent spinner that
        // never resolves.
        const name = err instanceof Error ? err.name : "";
        const timedOut = name === "TimeoutError" || name === "AbortError";
        setPlayerState("unavailable");
        setProbeState(null);
        setReason(timedOut ? "probe-timeout" : "network-error");
        return;
      }
      if (cancelled) return;

      if (result.state === "playable") {
        setPlayerState("playing");
        setProbeState(result.state);
        setReason(result.reason);
        // Only accept an absolute http(s) URL. The <video> src is the one place
        // a server-supplied string becomes a live subresource, so a relative or
        // exotic-scheme value (`javascript:`, `data:`) is dropped in favour of
        // the route URL rather than trusted.
        setResolvedUrl(isSafePlaybackUrl(result.url) ? result.url! : null);
        return;
      }

      if (result.state === "preparing") {
        setPlayerState("preparing");
        setProbeState(result.state);
        setReason(result.reason);
        pollsSoFar += 1;
        setPolls(pollsSoFar);
        if (pollsSoFar >= plan.maxPolls) {
          setPlayerState("unavailable");
          setProbeState(null);
          setReason("preparing-timeout");
          return;
        }
        // Ramped, not fixed — see POLL_SCHEDULE_MS. Scheduled AFTER the
        // response resolves (not on a fixed wall-clock cadence), so a slow
        // probe can never stack overlapping requests.
        timer = setTimeout(() => probeOnce(probeUrl), pollDelayMs(pollsSoFar, plan.schedule));
        return;
      }

      // "unavailable" or "unsupported" from the server — both terminal here;
      // isPermanentlyUnsupported (below) decides whether Retry shows.
      setPlayerState("unavailable");
      setProbeState(result.state);
      setReason(result.reason);
    }

    probeOnce(firstProbeUrl);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `attempt` is a
    // deliberate re-run trigger for manual Retry, not a value read below.
  }, [explicitPlayUrl ?? id, source, attempt]);

  function handleRetry() {
    setPlayerState("probing");
    setProbeState(null);
    setReason(undefined);
    setResolvedUrl(null);
    // A fresh attempt gets a fresh escape-hatch clock, exactly like a fresh
    // poll ceiling — otherwise Retry would re-show the fallback link instantly
    // and imply the new attempt had already been waiting.
    setPolls(0);
    setAttempt((n) => n + 1);
  }

  // Prefer the URL the probe already resolved (one fewer round trip, and media
  // Range requests go straight to the origin instead of re-entering the route
  // on every seek). Falls back to the redirecting route URL whenever the server
  // did not supply one.
  const playUrl = resolvedUrl ?? routePlayUrl;
  const permanentlyUnsupported = isPermanentlyUnsupported(probeState, reason);
  /**
   * The "Open on <platform>" fallback. Shown in the terminal shell as it always
   * was, AND — this is the new part — mid-`preparing`, once the wait has run
   * past PREPARING_ESCAPE_HATCH_POLLS. See that constant for why the reveal is
   * additive rather than a shortened ceiling.
   */
  const stuckPreparing =
    playerState === "preparing" && polls >= PREPARING_ESCAPE_HATCH_POLLS;
  const showFallbackLink =
    (playerState === "unavailable" || stuckPreparing) && !!postUrl;

  if (playerState === "playing") {
    return (
      <video
        key={attempt}
        src={playUrl}
        poster={posterUrl ?? undefined}
        controls
        autoPlay
        muted
        playsInline
        className="h-full w-full object-contain"
        onError={() => {
          setPlayerState("unavailable");
          setProbeState(null);
          setReason("video-playback-error");
        }}
        data-testid="inline-video-player"
      />
    );
  }

  if (playerState === "probing" || playerState === "preparing") {
    const isPreparing = playerState === "preparing";
    return (
      <div
        className="relative h-full w-full"
        data-testid={isPreparing ? "inline-video-player-preparing" : "inline-video-player-probing"}
      >
        {posterUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- dimmed
          // poster behind the probing/preparing spinner; no next/image size
          // context here.
          <img
            src={posterUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-40"
          />
        )}
        {/* Both loading states are captioned. A bare spinner tells the user
            nothing about what is happening or whether it will ever end, and
            reads as nothing at all to a screen reader — so `probing` carries
            its own copy rather than borrowing `preparing`'s or showing none. */}
        {/* Scrim depth is a LEGIBILITY constant, not a taste call. This copy is
            white-on-scrim over a poster whose brightness we do not control, so
            the worst case is a near-white frame. Measured (WCAG 2.x) against a
            pure-white poster: the old `bg-black/40` gave 2.73:1 for the primary
            line and 2.16:1 for the secondary — both far below AA, which is why
            a status message over a bright thumbnail was unreadable exactly when
            the user most needed to read it. `bg-black/60` with un-dimmed white
            gives 5.74:1 / 5.04:1 in that same worst case, and is the value the
            terminal shell below already uses — so the two states now match
            instead of the loading one being the weaker of the pair. */}
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center"
        >
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-white" />
          <span className="text-xs font-medium text-white">
            {isPreparing ? "Preparing this video…" : "Loading video…"}
          </span>
          <span className="text-[11px] text-white/90">
            {isPreparing
              ? preparingSecondaryMessage(reason)
              : "Checking whether this video is ready to play."}
          </span>
          {/* The escape hatch. The spinner above keeps spinning and the poll
              keeps running — this only stops the wait from being a dead end
              once it has clearly outlasted a healthy mirror. */}
          {showFallbackLink && (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-white underline underline-offset-2 hover:text-white"
              data-testid="inline-video-player-preparing-fallback"
            >
              Watch it on {platformLabel(platform)} instead
              <ArrowUpRight className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full" data-testid="inline-video-player-unavailable">
      {posterUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- poster-only
        // fallback for the unavailable state; no next/image size context here.
        <img src={posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
      )}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center">
        <span className="text-xs text-white/90">{unavailableMessage(platform, reason)}</span>
        {!permanentlyUnsupported && (
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-xs font-semibold text-black shadow"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        )}
        {showFallbackLink && (
          <a
            href={postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-white/90 underline underline-offset-2 hover:text-white"
          >
            Open on {platformLabel(platform)}
            <ArrowUpRight className="h-3 w-3" />
          </a>
        )}
      </div>
    </div>
  );
}
