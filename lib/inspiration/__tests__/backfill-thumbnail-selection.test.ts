import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  planBackfillAction,
  resolveBackfillThumbnail,
  type BackfillDeps,
} from "@/lib/inspiration/backfill-thumbnail-selection";

const DURABLE = "https://media.rippleugc.com/inspiration/example-videos/x.jpg";
const S3_DURABLE =
  "https://my-bucket.s3.us-east-1.amazonaws.com/inspiration/example-videos/x.jpg";
const DEAD = "https://scontent.cdninstagram.com/v/old.jpg?sig=expired";
const FRESH = "https://scontent.cdninstagram.com/v/fresh.jpg?sig=new";

describe("planBackfillAction — pure selection logic", () => {
  it("skips a null thumbnailUrl", () => {
    expect(
      planBackfillAction({ thumbnailUrl: null, postUrl: null, platform: "INSTAGRAM" }),
    ).toEqual({ action: "skip", reason: "no-thumbnail" });
  });

  it("skips an already-durable media.rippleugc.com url", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: DURABLE,
        postUrl: "https://instagram.com/p/x",
        platform: "INSTAGRAM",
      }),
    ).toEqual({ action: "skip", reason: "already-durable" });
  });

  it("skips an already-durable S3 url", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: S3_DURABLE,
        postUrl: null,
        platform: "TIKTOK",
      }),
    ).toEqual({ action: "skip", reason: "already-durable" });
  });

  it("marks a non-durable INSTAGRAM row with a postUrl as healable", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: DEAD,
        postUrl: "https://instagram.com/p/x",
        platform: "INSTAGRAM",
      }),
    ).toEqual({ action: "mirror-then-heal-if-dead", healable: true });
  });

  it("marks a non-durable TIKTOK row with a postUrl as healable", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: DEAD,
        postUrl: "https://tiktok.com/@x/video/1",
        platform: "TIKTOK",
      }),
    ).toEqual({ action: "mirror-then-heal-if-dead", healable: true });
  });

  it("marks a non-durable YOUTUBE row with a postUrl as healable", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: DEAD,
        postUrl: "https://youtube.com/watch?v=abc",
        platform: "YOUTUBE",
      }),
    ).toEqual({ action: "mirror-then-heal-if-dead", healable: true });
  });

  it("marks a non-durable row with NO postUrl as NOT healable", () => {
    expect(
      planBackfillAction({ thumbnailUrl: DEAD, postUrl: null, platform: "INSTAGRAM" }),
    ).toEqual({ action: "mirror-then-heal-if-dead", healable: false });
  });

  it("marks a non-durable row on an unrecognised platform as NOT healable", () => {
    expect(
      planBackfillAction({
        thumbnailUrl: DEAD,
        postUrl: "https://facebook.com/x",
        platform: "FACEBOOK",
      }),
    ).toEqual({ action: "mirror-then-heal-if-dead", healable: false });
  });
});

describe("resolveBackfillThumbnail — mirror-then-heal resolution", () => {
  let deps: BackfillDeps;
  let mirror: ReturnType<typeof vi.fn<BackfillDeps["mirror"]>>;
  let recoverFreshUrl: ReturnType<typeof vi.fn<BackfillDeps["recoverFreshUrl"]>>;

  beforeEach(() => {
    mirror = vi.fn();
    recoverFreshUrl = vi.fn();
    deps = { mirror, recoverFreshUrl };
  });

  it("is a pure no-op (zero network) for an already-durable row — IDEMPOTENCY", async () => {
    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DURABLE, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );
    expect(result).toEqual({ outcome: "already-durable", finalUrl: null });
    expect(mirror).not.toHaveBeenCalled();
    expect(recoverFreshUrl).not.toHaveBeenCalled();
  });

  it("skips (zero network) a row with no thumbnail at all", async () => {
    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: null, postUrl: null, platform: "INSTAGRAM" },
      "key-1",
      deps,
    );
    expect(result).toEqual({ outcome: "skipped-no-thumbnail", finalUrl: null });
    expect(mirror).not.toHaveBeenCalled();
    expect(recoverFreshUrl).not.toHaveBeenCalled();
  });

  it("resolves via the DIRECT mirror when the stored url is still alive", async () => {
    mirror.mockResolvedValueOnce({ url: DURABLE, durable: true });

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "mirrored", finalUrl: DURABLE });
    expect(mirror).toHaveBeenCalledExactlyOnceWith("key-1", DEAD);
    // Direct mirror succeeded — never falls through to heal.
    expect(recoverFreshUrl).not.toHaveBeenCalled();
  });

  it("falls through to HEAL when the direct mirror fails, then mirrors the recovered url", async () => {
    // Direct mirror is best-effort — on failure it reports durable:false and
    // carries the ORIGINAL (still non-durable) url, per
    // mirrorThumbnailToStorage's contract.
    mirror.mockResolvedValueOnce({ url: DEAD, durable: false, reason: "upstream-not-ok" });
    recoverFreshUrl.mockResolvedValueOnce(FRESH);
    mirror.mockResolvedValueOnce({ url: DURABLE, durable: true });

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "healed-and-mirrored", finalUrl: DURABLE });
    expect(mirror).toHaveBeenNthCalledWith(1, "key-1", DEAD);
    expect(recoverFreshUrl).toHaveBeenCalledExactlyOnceWith(
      "INSTAGRAM",
      "https://instagram.com/p/x",
    );
    expect(mirror).toHaveBeenNthCalledWith(2, "key-1", FRESH);
  });

  it("does NOT attempt heal when the row isn't healable (no postUrl)", async () => {
    mirror.mockResolvedValueOnce({ url: DEAD, durable: false, reason: "upstream-not-ok" });

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: null, platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "needs-rescrape", finalUrl: null });
    expect(recoverFreshUrl).not.toHaveBeenCalled();
  });

  it("reports needs-rescrape when direct mirror AND heal both fail", async () => {
    mirror.mockResolvedValueOnce({ url: DEAD, durable: false, reason: "upstream-not-ok" });
    recoverFreshUrl.mockResolvedValueOnce(null); // heal also failed

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "needs-rescrape", finalUrl: null });
    expect(mirror).toHaveBeenCalledTimes(1); // only the direct attempt — no 2nd mirror call
  });

  it("reports needs-rescrape when heal recovers a url but mirroring THAT also fails", async () => {
    mirror.mockResolvedValueOnce({ url: DEAD, durable: false, reason: "upstream-not-ok" });
    recoverFreshUrl.mockResolvedValueOnce(FRESH);
    mirror.mockResolvedValueOnce({ url: FRESH, durable: false, reason: "upstream-not-ok" }); // mirror of the fresh url also failed

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "needs-rescrape", finalUrl: null });
  });

  it("never throws even if a dependency rejects — falls back to needs-rescrape (fail-open)", async () => {
    mirror.mockRejectedValueOnce(new Error("s3 down"));

    const result = await resolveBackfillThumbnail(
      { thumbnailUrl: DEAD, postUrl: "https://instagram.com/p/x", platform: "INSTAGRAM" },
      "key-1",
      deps,
    );

    expect(result).toEqual({ outcome: "needs-rescrape", finalUrl: null });
  });
});
