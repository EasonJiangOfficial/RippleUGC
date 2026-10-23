/**
 * Instagram media-id precision — regression suite.
 *
 * ─── The bug ──────────────────────────────────────────────────────────────
 * IG media ids (`pk`) are 19-digit 64-bit integers. `Number.MAX_SAFE_INTEGER`
 * is 9007199254740991 (16 digits), so `JSON.parse` — which axios runs as its
 * DEFAULT `transformResponse` — silently rounds every one of them to a
 * float64 before application code ever sees the value:
 *
 *     JSON.parse('{"pk":3912497889073777967}').pk  →  3912497889073778000
 *
 * A downstream `String(media.pk)` then produces a well-formed string of the
 * WRONG id, which is why asserting `typeof id === "string"` proves nothing.
 * Every test below pins the exact VALUE.
 *
 * ─── Why it produced duplicates ───────────────────────────────────────────
 * Two ingest paths write `PublicCreatorVideo.platformVideoId` for the same
 * Instagram post:
 *   - the looter2 scrape  (lib/scrape/instagram-inspiration.ts) — was lossy
 *   - the PFM-preferred refresh (lib/scrape/pfm-preferred.ts) — decodes the
 *     permalink shortcode with BigInt, so it was always EXACT
 * The rounded id and the exact id are different strings, so the
 * `@@unique([creatorId, platformVideoId])` key never fired and the post was
 * stored twice. A read-only production probe on 2026-07-24 found 5,556 such
 * duplicate groups / 5,800 surplus rows (33.2% of the table), 94.8% of them
 * an exact+rounded pair of exactly this shape.
 *
 * Every id constant below is REAL production data: the shortcodes are live
 * permalinks and the pks are their BigInt decodings, cross-checked against
 * duplicate rows found in the production table.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  quotePrecisionLosingIntegers,
  parseJsonPreservingBigIntegers,
  LOSSLESS_JSON_TRANSFORM,
} from "@/lib/scrape/lossless-json";
import { igShortcodeToPk } from "@/lib/scrape/pfm-preferred";

// ─── Real production ids ────────────────────────────────────────────────────

/** Live IG permalink slug; its BigInt decoding is EXACT_PK. */
const SHORTCODE = "DZL_BnOtU0v";
/** The true 19-digit media id behind SHORTCODE. */
const EXACT_PK = "3912497889073777967";
/** What `JSON.parse` turns EXACT_PK into — the corrupted value we shipped. */
const ROUNDED_PK = "3912497889073778000";

/** A second real pair, used to prove the fix is not tuned to one value. */
const SHORTCODE_2 = "DZjGsrouiCg";
const EXACT_PK_2 = "3919005559532691616";
const ROUNDED_PK_2 = "3919005559532691500";

describe("Instagram id precision — the hazard is real", () => {
  it("JSON.parse corrupts a real 19-digit IG media id (this is what we were shipping)", () => {
    // Not testing our code — pinning the platform behaviour the fix exists
    // for. If this ever stops being true the rest of the suite is moot.
    const parsed = JSON.parse(`{"pk":${EXACT_PK}}`) as { pk: number };
    expect(String(parsed.pk)).toBe(ROUNDED_PK);
    expect(String(parsed.pk)).not.toBe(EXACT_PK);
  });

  it("a String() cast AFTER JSON.parse cannot recover the lost digits", () => {
    const parsed = JSON.parse(`{"pk":${EXACT_PK}}`) as { pk: number };
    const cast = String(parsed.pk);
    // Well-formed string, correct type, WRONG value — which is exactly why a
    // `typeof id === "string"` assertion would have passed on corrupt data.
    expect(typeof cast).toBe("string");
    expect(cast).not.toBe(EXACT_PK);
  });

  it("the two ingest paths disagreed: BigInt-decoded shortcode !== rounded pk", () => {
    // igShortcodeToPk is the PFM path and was always exact. This inequality
    // IS the duplicate-row mechanism.
    expect(igShortcodeToPk(SHORTCODE)).toBe(EXACT_PK);
    expect(igShortcodeToPk(SHORTCODE)).not.toBe(ROUNDED_PK);
  });
});

describe("quotePrecisionLosingIntegers", () => {
  it("preserves a real 19-digit IG pk exactly", () => {
    const parsed = parseJsonPreservingBigIntegers<{ pk: string }>(
      `{"pk":${EXACT_PK}}`,
    );
    expect(parsed.pk).toBe(EXACT_PK);
  });

  it("preserves a second real pk exactly", () => {
    const parsed = parseJsonPreservingBigIntegers<{ pk: string }>(
      `{"pk":${EXACT_PK_2}}`,
    );
    expect(parsed.pk).toBe(EXACT_PK_2);
  });

  it("leaves safe integers as numbers with their original values", () => {
    // taken_at (10 digits), counts — must NOT become strings, or every
    // downstream arithmetic consumer changes behaviour.
    const parsed = parseJsonPreservingBigIntegers<{
      taken_at: number;
      play_count: number;
      zero: number;
      max_safe: number;
    }>(
      `{"taken_at":1753382400,"play_count":1234567,"zero":0,"max_safe":${Number.MAX_SAFE_INTEGER}}`,
    );
    expect(parsed.taken_at).toBe(1753382400);
    expect(parsed.play_count).toBe(1234567);
    expect(parsed.zero).toBe(0);
    expect(parsed.max_safe).toBe(Number.MAX_SAFE_INTEGER);
    expect(typeof parsed.taken_at).toBe("number");
    expect(typeof parsed.max_safe).toBe("number");
  });

  it("quotes the first integer ABOVE MAX_SAFE_INTEGER and nothing below it", () => {
    const justOver = "9007199254740993"; // 2^53 + 1 — not representable
    const parsed = parseJsonPreservingBigIntegers<{ a: unknown; b: unknown }>(
      `{"a":${justOver},"b":9007199254740991}`,
    );
    expect(parsed.a).toBe(justOver);
    expect(parsed.b).toBe(9007199254740991);
  });

  it("never rewrites digits that live inside a string", () => {
    const raw = `{"caption":"call 3912497889073777967 now","pk":${EXACT_PK}}`;
    const parsed = parseJsonPreservingBigIntegers<{
      caption: string;
      pk: string;
    }>(raw);
    expect(parsed.caption).toBe("call 3912497889073777967 now");
    expect(parsed.pk).toBe(EXACT_PK);
  });

  it("handles escaped quotes and backslashes without losing string tracking", () => {
    // A naive scanner treats the \" as the end of the string and then starts
    // quoting digits that are actually caption text.
    const raw = `{"caption":"he said \\"3912497889073777967\\" ok","trail":"c:\\\\path\\\\","pk":${EXACT_PK}}`;
    const parsed = parseJsonPreservingBigIntegers<{
      caption: string;
      trail: string;
      pk: string;
    }>(raw);
    expect(parsed.caption).toBe('he said "3912497889073777967" ok');
    expect(parsed.trail).toBe("c:\\path\\");
    expect(parsed.pk).toBe(EXACT_PK);
  });

  it("leaves floats and exponents untouched", () => {
    const parsed = parseJsonPreservingBigIntegers<{
      f: number;
      e: number;
      neg: number;
    }>(`{"f":1.5,"e":1.2345678901234567e21,"neg":-12.5}`);
    expect(parsed.f).toBe(1.5);
    expect(parsed.e).toBe(1.2345678901234567e21);
    expect(parsed.neg).toBe(-12.5);
  });

  it("does not treat a long FRACTIONAL digit run as a quotable integer", () => {
    // Regression guard found by mutation testing: if the fraction/exponent
    // check is skipped, the digits after the `.` get rescanned as a
    // standalone integer. "9007199254740993" does not survive a float64
    // round-trip, so it would be quoted mid-literal — `1."9007…"` — and the
    // whole payload would fail to parse. Both values below have fractional
    // runs chosen to be precision-losing on their own.
    const parsed = parseJsonPreservingBigIntegers<{
      a: number;
      b: number;
      c: number;
    }>(`{"a":1.9007199254740993,"b":0.1234567890123456789,"c":2.5e-19}`);
    expect(parsed.a).toBe(1.9007199254740993);
    expect(parsed.b).toBe(0.1234567890123456789);
    expect(parsed.c).toBe(2.5e-19);
  });

  it("does not corrupt an exponent whose digits follow a big mantissa", () => {
    // The exponent tail must be consumed with the literal, not rescanned.
    const parsed = parseJsonPreservingBigIntegers<{ v: number }>(
      `{"v":9007199254740993e2}`,
    );
    expect(parsed.v).toBe(9007199254740993e2);
  });

  it("preserves a precision-losing NEGATIVE integer", () => {
    const parsed = parseJsonPreservingBigIntegers<{ n: string }>(
      `{"n":-${EXACT_PK}}`,
    );
    expect(parsed.n).toBe(`-${EXACT_PK}`);
  });

  it("preserves big ids nested in arrays and objects", () => {
    const raw = `{"items":[{"pk":${EXACT_PK}},{"pk":${EXACT_PK_2}}]}`;
    const parsed = parseJsonPreservingBigIntegers<{
      items: { pk: string }[];
    }>(raw);
    expect(parsed.items.map((i) => i.pk)).toEqual([EXACT_PK, EXACT_PK_2]);
  });

  it("returns the input unchanged when nothing needs quoting", () => {
    const raw = `{"a":1,"b":"x"}`;
    expect(quotePrecisionLosingIntegers(raw)).toBe(raw);
  });

  it("LOSSLESS_JSON_TRANSFORM returns non-JSON bodies verbatim instead of throwing", () => {
    // Error paths read `err.response.data?.message`; a gateway HTML page must
    // not blow up the transform.
    const html = "<html>502 Bad Gateway</html>";
    expect(LOSSLESS_JSON_TRANSFORM[0](html)).toBe(html);
    expect(LOSSLESS_JSON_TRANSFORM[0]("")).toBe("");
    const alreadyParsed = { pk: "x" };
    expect(LOSSLESS_JSON_TRANSFORM[0](alreadyParsed)).toBe(alreadyParsed);
  });
});

// ─── End-to-end through the real looter2 fetcher ────────────────────────────
//
// This is the test that fails on the pre-fix code. The axios mock below is
// TRANSPORT-FAITHFUL: it hands the fetcher a RAW JSON STRING body and applies
// `config.transformResponse` exactly the way axios does — falling back to
// axios's default `JSON.parse` when the caller supplies none. So the assertion
// exercises the production wiring: without `transformResponse` on the call,
// the raw 19-digit `pk` is rounded and the expected value never appears.

const mockAxiosGet = vi.fn<(...args: unknown[]) => unknown>();
const mockFindUnique = vi.fn<(arg?: unknown) => unknown>();
const mockUpdateMany = vi.fn<(arg?: unknown) => unknown>(async () => ({
  count: 1,
}));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (arg: unknown) => mockFindUnique(arg),
      updateMany: (arg: unknown) => mockUpdateMany(arg),
    },
  },
}));

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

/**
 * Replicate axios's response pipeline: `transformResponse` is applied to the
 * RAW body string, and when the caller supplies none axios uses `JSON.parse`.
 * Modelling the default is what makes this a real regression test rather than
 * a test of the mock.
 */
function axiosLikeResponse(rawBody: string, config: unknown) {
  const t = (config as { transformResponse?: unknown } | undefined)
    ?.transformResponse;
  let data: unknown;
  if (Array.isArray(t)) {
    data = t.reduce<unknown>((acc, fn) => (fn as (x: unknown) => unknown)(acc), rawBody);
  } else if (typeof t === "function") {
    data = (t as (x: unknown) => unknown)(rawBody);
  } else {
    data = JSON.parse(rawBody); // axios's default transform
  }
  return { data, status: 200, headers: {} };
}

describe("looter2 → InspirationVideoData: exact id survives the wire", () => {
  beforeEach(() => {
    mockAxiosGet.mockReset();
    mockFindUnique.mockReset();
    mockUpdateMany.mockReset();
    mockUpdateMany.mockResolvedValue({ count: 1 });
    process.env.RAPIDAPI_KEY = "test-key";
  });

  afterEach(() => {
    delete process.env.RAPIDAPI_KEY;
  });

  /** Raw /user-feeds body with UNQUOTED 19-digit pks, exactly as IG sends it. */
  function rawFeedBody(): string {
    return JSON.stringify({
      status: true,
      items: ["__ITEM1__", "__ITEM2__"],
      next_max_id: null,
      more_available: false,
    })
      .replace(
        '"__ITEM1__"',
        `{"pk":${EXACT_PK},"code":"${SHORTCODE}","media_type":2,` +
          `"caption":{"text":"first"},"play_count":1000,"like_count":10,` +
          `"comment_count":2,"taken_at":1753382400,` +
          `"image_versions2":{"candidates":[{"url":"https://cdn/t1.jpg"}]},` +
          `"video_versions":[{"url":"https://cdn/v1.mp4"}]}`,
      )
      .replace(
        '"__ITEM2__"',
        `{"pk":${EXACT_PK_2},"code":"${SHORTCODE_2}","media_type":2,` +
          `"caption":{"text":"second"},"play_count":2000,"like_count":20,` +
          `"comment_count":4,"taken_at":1753382500,` +
          `"image_versions2":{"candidates":[{"url":"https://cdn/t2.jpg"}]},` +
          `"video_versions":[{"url":"https://cdn/v2.mp4"}]}`,
      );
  }

  function wireMocks() {
    // Warm creator: igUserId cached, so the /id call is skipped.
    mockFindUnique.mockResolvedValue({ igUserId: "787132" });
    mockAxiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      const config = args[1];
      if (url.includes("/reels")) {
        return axiosLikeResponse(
          JSON.stringify({
            status: "ok",
            items: [],
            paging_info: { max_id: null, more_available: false },
          }),
          config,
        );
      }
      if (url.includes("/user-feeds")) {
        return axiosLikeResponse(rawFeedBody(), config);
      }
      if (url.includes("/id")) {
        return axiosLikeResponse(
          JSON.stringify({ status: true, user_id: 787132, username: "someuser" }),
          config,
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
  }

  it("keeps the EXACT 19-digit pk end to end (fails without the lossless transform)", async () => {
    wireMocks();
    vi.resetModules();
    const { fetchInstagramCreatorPostsViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );

    const videos = await fetchInstagramCreatorPostsViaRapidApi("someuser", 10);

    const ids = videos.map((v) => v.platformVideoId);
    expect(ids).toContain(EXACT_PK);
    expect(ids).toContain(EXACT_PK_2);
    // The precise failure mode: the rounded form must never be stored.
    expect(ids).not.toContain(ROUNDED_PK);
    expect(ids).not.toContain(ROUNDED_PK_2);
  });

  it("scrape id and PFM id agree, so the two paths dedupe onto one row", async () => {
    // The actual duplicate fix: the scrape path's id for a post must equal
    // what the PFM path derives from the same post's permalink shortcode.
    wireMocks();
    vi.resetModules();
    const { fetchInstagramCreatorPostsViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );

    const videos = await fetchInstagramCreatorPostsViaRapidApi("someuser", 10);
    const first = videos.find((v) => v.postUrl.includes(SHORTCODE));
    expect(first).toBeDefined();
    expect(first!.platformVideoId).toBe(igShortcodeToPk(SHORTCODE));
  });
});

// ─── igMediaIdOf ────────────────────────────────────────────────────────────

describe("igMediaIdOf", () => {
  it("returns the exact pk when it arrives as a precision-safe string", async () => {
    const { igMediaIdOf } = await import("@/lib/scrape/instagram-inspiration");
    expect(igMediaIdOf({ pk: EXACT_PK })).toBe(EXACT_PK);
  });

  it("strips the _<ownerId> suffix so `id` and `pk` land in ONE id space", async () => {
    const { igMediaIdOf } = await import("@/lib/scrape/instagram-inspiration");
    // /user-feeds gives `pk`; some endpoints give only `id` with the suffix.
    // Before the fix these produced two different platformVideoIds for one
    // post — a second way to duplicate a row.
    expect(igMediaIdOf({ id: `${EXACT_PK}_787132` })).toBe(EXACT_PK);
    expect(igMediaIdOf({ pk: EXACT_PK, id: `${EXACT_PK}_787132` })).toBe(
      EXACT_PK,
    );
  });

  it("prefers pk over id", async () => {
    const { igMediaIdOf } = await import("@/lib/scrape/instagram-inspiration");
    expect(igMediaIdOf({ pk: EXACT_PK, id: `${EXACT_PK_2}_1` })).toBe(EXACT_PK);
  });

  it("returns null for missing / unusable ids rather than an empty string", async () => {
    const { igMediaIdOf } = await import("@/lib/scrape/instagram-inspiration");
    // An empty string would collide on (creatorId, platformVideoId).
    expect(igMediaIdOf({})).toBeNull();
    expect(igMediaIdOf({ pk: null })).toBeNull();
    expect(igMediaIdOf({ pk: "" })).toBeNull();
    expect(igMediaIdOf({ pk: {} })).toBeNull();
    expect(igMediaIdOf({ pk: "_787132" })).toBeNull();
  });
});

/**
 * COVERAGE, as distinct from behaviour.
 *
 * Everything above proves the transform WORKS and that one end-to-end path
 * uses it. None of it stops a NEW module from fetching Looter2 with a plain
 * axios/fetch and silently reintroducing the 8,260-row corruption — which is
 * how the bug happened the first time.
 *
 * Swept 2026-08-05 and clean: exactly TWO modules issue Looter2 requests, and
 * both apply the transform. A raw grep suggested a third —
 * lib/scrape/instagram-inspiration.ts — but it only NAMES the host and the
 * transform in prose; with comments stripped it is neither a caller nor a
 * user. Deriving beats listing, which is the whole point of this block. lib/scrape/hashtag-discovery.ts mentions the host but is
 * TikTok-only in code (its IG references are comments about a retired
 * approach) — which is why comments are stripped before matching here, and
 * why TikTok is out of scope at all: its provider QUOTES its ids, and it
 * measured 0.04% float64-representable against Instagram's 57.3%.
 */
describe("every Looter2 caller uses the lossless transform", () => {
  const ROOT = process.cwd();

  const sources = (): string[] => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(join(ROOT, rel)).isDirectory()) {
          if (name === "__tests__" || name === "node_modules" || name === ".next") continue;
          walk(rel);
        } else if (/\.tsx?$/.test(name) && !name.includes(".test.")) {
          out.push(rel);
        }
      }
    };
    for (const top of ["lib", "app", "worker"]) walk(top);
    return out;
  };

  const codeOf = (f: string) =>
    readFileSync(join(ROOT, f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

  it("only the known modules issue Looter2 requests", () => {
    const callers = sources().filter((f) => {
      const code = codeOf(f);
      const hitsLooter = /LOOTER2_HOST|instagram-looter2/.test(code);
      const doesHttp = /\baxios\b|\bfetch\(/.test(code);
      return hitsLooter && doesHttp;
    });
    expect(callers.sort()).toEqual([
      "lib/scrape/looter2-discovery.ts",
      "lib/scrape/looter2.ts",
    ]);
  });

  it("and every one of them applies the transform", () => {
    for (const f of [
      "lib/scrape/looter2-discovery.ts",
      "lib/scrape/looter2.ts",
    ]) {
      expect(codeOf(f)).toContain("LOSSLESS_JSON_TRANSFORM");
    }
  });
});
