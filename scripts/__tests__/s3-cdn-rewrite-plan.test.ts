/**
 * Unit tests for the decision core of the S3 → CDN backlog rewrite (#56).
 *
 * These cover the single most consequential function in a ~14,000-row
 * production UPDATE — which, until this file existed, had NO tests at all,
 * because it lived inside an executable whose import runs `main()` and opens a
 * Prisma connection. `scripts/s3-cdn-rewrite-plan.ts` is the extracted pure
 * half; nothing here touches a database, the network, `process.env`, or argv.
 *
 * The fixture table below is the contract. Every case is classified, and the
 * SAME table is reused to assert three whole-set invariants that are easy to
 * state and hard to keep true by hand:
 *
 *   1. IDEMPOTENCE — `rewriteToCdn(rewriteToCdn(x)) === rewriteToCdn(x)`.
 *      This is what makes an interrupted 14k-row run safe to re-run.
 *   2. SELECTOR ⊇ PREDICATE — every value the classifier is willing to rewrite
 *      is also matched by the SQL `LIKE` that preselects candidate rows. A
 *      selector narrower than the predicate silently strands rows.
 *   3. NO INVENTED HOSTS — a rewritten value is always on the CDN origin.
 */
import { describe, it, expect } from "vitest";
import {
  BARE_CANDIDATE_LIKE,
  BARE_CANDIDATE_LIKE_OPERATOR,
  classifyMediaUrl,
  redactMediaUrlForLog,
  resolveCdnOriginOrDefault,
  resolveRunMode,
  rewriteToCdn,
  toCdnUrl,
  validateCdnOrigin,
  type MediaUrlClass,
} from "../s3-cdn-rewrite-plan";
import { MEDIA_CDN_HOST, normalizeStoredMediaUrl } from "@/lib/storage-url";

const CDN = "https://media.rippleugc.com";
const BUCKET_HOST = "auto-ugc-videos.s3.us-east-1.amazonaws.com";

/**
 * `value` → expected classification, plus the expected rewrite target when the
 * expectation is `rewritable`. Reused by the whole-set invariants below, so
 * adding a case here automatically extends idempotence + selector coverage.
 */
const FIXTURES: {
  name: string;
  value: string | null | undefined;
  kind: MediaUrlClass;
  to?: string;
}[] = [
  // ── the happy path: what getPublicUrl emitted while MEDIA_CDN_URL was unset
  {
    name: "bare bucket URL (inspiration thumbnail)",
    value: `https://${BUCKET_HOST}/inspiration/example-videos/abc123.jpg`,
    kind: "rewritable",
    to: `${CDN}/inspiration/example-videos/abc123.jpg`,
  },
  {
    name: "bare bucket URL (user-scoped post media)",
    value: `https://${BUCKET_HOST}/cmabc123/video-9.mp4`,
    kind: "rewritable",
    to: `${CDN}/cmabc123/video-9.mp4`,
  },
  {
    name: "bare bucket URL with a percent-encoded key (Drive filename)",
    value: `https://${BUCKET_HOST}/u1/lowkey%20both%3F%3F.mp4`,
    kind: "rewritable",
    to: `${CDN}/u1/lowkey%20both%3F%3F.mp4`,
  },
  {
    name: "legacy DASH-region host (bucket.s3-us-west-2.amazonaws.com)",
    value: "https://auto-ugc-videos.s3-us-west-2.amazonaws.com/thumbs/x.jpg",
    kind: "rewritable",
    to: `${CDN}/thumbs/x.jpg`,
  },
  {
    name: "dotted bucket name",
    value: "https://media.auto-ugc.s3.eu-west-1.amazonaws.com/thumbs/y.jpg",
    kind: "rewritable",
    to: `${CDN}/thumbs/y.jpg`,
  },
  {
    name: "uppercase host (Postgres LIKE is case-sensitive, URL hosts are not)",
    value: `https://${BUCKET_HOST.toUpperCase()}/thumbs/z.jpg`,
    kind: "rewritable",
    to: `${CDN}/thumbs/z.jpg`,
  },

  // ── already migrated
  {
    name: "already on the CDN",
    value: `${CDN}/inspiration/example-videos/abc123.jpg`,
    kind: "already-cdn",
  },
  {
    name: "already on the CDN, with a query string",
    value: `${CDN}/thumbs/a.jpg?v=2`,
    kind: "already-cdn",
  },

  // ── empty / absent
  { name: "null", value: null, kind: "empty" },
  { name: "undefined", value: undefined, kind: "empty" },
  { name: "empty string", value: "", kind: "empty" },
  { name: "whitespace only", value: "   \n\t ", kind: "empty" },

  // ── malformed
  {
    name: "the [SENSITIVE] corruption (unparseable, 1,018 real rows)",
    value: "[SENSITIVE]/inspiration/example-videos/abc123.jpg",
    kind: "malformed",
  },
  {
    name: "a relative path (repair-malformed-platformpost-mediaurls.ts territory)",
    value: "/thumbs/abc.jpg",
    kind: "malformed",
  },
  { name: "plain garbage", value: "not a url at all", kind: "malformed" },
  { name: "scheme-relative URL", value: `//${BUCKET_HOST}/thumbs/a.jpg`, kind: "malformed" },

  // ── signed / query-bearing
  {
    name: "presigned GET (SigV4 — unaffected by removing public read)",
    value:
      `https://${BUCKET_HOST}/u1/v.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
      `&X-Amz-Credential=REDACTED&X-Amz-Date=20260701T000000Z&X-Amz-Expires=3600` +
      `&X-Amz-SignedHeaders=host&X-Amz-Signature=deadbeef`,
    kind: "presigned",
  },
  {
    name: "bare bucket URL carrying a NON-signature query",
    value: `https://${BUCKET_HOST}/thumbs/a.jpg?versionId=abc`,
    kind: "query-string",
  },
  {
    name: "bare bucket URL with a raw #fragment (key would be truncated)",
    value: `https://${BUCKET_HOST}/thumbs/a.jpg#part2.jpg`,
    kind: "fragment",
  },

  // ── shapes getPublicUrl never emits
  {
    name: "bucket root, no object key",
    value: `https://${BUCKET_HOST}/`,
    kind: "bucket-root",
  },
  {
    name: "path-style S3 URL (first segment is the BUCKET, not the key)",
    value: "https://s3.us-east-1.amazonaws.com/auto-ugc-videos/thumbs/a.jpg",
    kind: "foreign-host",
  },
  {
    name: "a different AWS service entirely",
    value: "https://sqs.us-east-1.amazonaws.com/1234/queue",
    kind: "foreign-host",
  },
  {
    name: "an Instagram CDN thumbnail (expiring, not ours)",
    value: "https://scontent.cdninstagram.com/v/t51.29350-15/abc.jpg?_nc_ht=x",
    kind: "foreign-host",
  },
  {
    name: "a YouTube thumbnail",
    value: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
    kind: "foreign-host",
  },
  {
    name: "a lookalike host that merely CONTAINS the bucket host",
    value: `https://evil.com/${BUCKET_HOST}/thumbs/a.jpg`,
    kind: "foreign-host",
  },
  {
    name: "a lookalike host that merely ENDS with a bucket-ish label",
    value: "https://auto-ugc-videos.s3.us-east-1.amazonaws.com.evil.com/a.jpg",
    kind: "foreign-host",
  },
];

describe("classifyMediaUrl — one decision per persisted value", () => {
  for (const f of FIXTURES) {
    it(`classifies ${f.name} as ${f.kind}`, () => {
      const decision = classifyMediaUrl(f.value, CDN);
      expect(decision.kind).toBe(f.kind);
      expect(decision.to).toBe(f.kind === "rewritable" ? (f.to ?? null) : null);
    });
  }

  it("trims surrounding whitespace before deciding", () => {
    const decision = classifyMediaUrl(
      `  https://${BUCKET_HOST}/thumbs/a.jpg  `,
      CDN,
    );
    expect(decision).toEqual({
      kind: "rewritable",
      to: `${CDN}/thumbs/a.jpg`,
    });
  });

  it("copies the path VERBATIM — never re-encodes an already-encoded key", () => {
    // Double-encoding would turn %20 into %2520 and 404 on a key that exists.
    const encoded = `https://${BUCKET_HOST}/u1/a%20b%2Bc%23d.mp4`;
    expect(toCdnUrl(encoded, CDN)).toBe(`${CDN}/u1/a%20b%2Bc%23d.mp4`);
  });

  it("honours a CDN origin that carries a path prefix", () => {
    const prefixed = "https://media.rippleugc.com/assets";
    expect(toCdnUrl(`https://${BUCKET_HOST}/thumbs/a.jpg`, prefixed)).toBe(
      "https://media.rippleugc.com/assets/thumbs/a.jpg",
    );
  });

  it("treats a value already on the CDN host as already-cdn even under a path prefix", () => {
    // Host equality, not string prefix: a row written before the prefix existed
    // must not be re-prefixed into `/assets/assets/…`.
    expect(
      classifyMediaUrl(
        "https://media.rippleugc.com/thumbs/a.jpg",
        "https://media.rippleugc.com/assets",
      ).kind,
    ).toBe("already-cdn");
  });

  it("throws rather than guessing when the CDN origin is itself invalid", () => {
    expect(() =>
      classifyMediaUrl(`https://${BUCKET_HOST}/a.jpg`, "[SENSITIVE]"),
    ).toThrow(/not a valid absolute URL/);
  });
});

describe("whole-set invariants", () => {
  /**
   * A minimal SQL `LIKE` / `ILIKE` evaluator — `%` = any run, `_` = any single
   * char, everything else literal. Only used to assert the selector/predicate
   * relationship without a database.
   */
  function likeMatches(
    pattern: string,
    value: string,
    operator: "LIKE" | "ILIKE" = "LIKE",
  ): boolean {
    const source = pattern
      .split("")
      .map((c) =>
        c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("");
    return new RegExp(`^${source}$`, operator === "ILIKE" ? "si" : "s").test(value);
  }

  it("the LIKE evaluator itself behaves (guard against a vacuous invariant)", () => {
    expect(likeMatches("%b%", "abc")).toBe(true);
    expect(likeMatches("%b%", "ac")).toBe(false);
    expect(likeMatches("a_c", "abc")).toBe(true);
    expect(likeMatches("a_c", "abbc")).toBe(false);
    // `.` in the pattern must be literal, not "any char".
    expect(likeMatches("a.c", "abc")).toBe(false);
    // LIKE is case-sensitive; ILIKE is not. This distinction is the whole
    // reason `BARE_CANDIDATE_LIKE_OPERATOR` exists.
    expect(likeMatches("%b%", "ABC", "LIKE")).toBe(false);
    expect(likeMatches("%b%", "ABC", "ILIKE")).toBe(true);
  });

  it("SELECTOR ⊇ PREDICATE: every rewritable value matches BARE_CANDIDATE_LIKE", () => {
    const rewritable = FIXTURES.filter((f) => f.kind === "rewritable");
    expect(rewritable.length).toBeGreaterThan(0);
    for (const f of rewritable) {
      expect(
        likeMatches(BARE_CANDIDATE_LIKE, f.value as string, BARE_CANDIDATE_LIKE_OPERATOR),
        `${f.name} must be preselected by the SQL selector`,
      ).toBe(true);
    }
  });

  it("REGRESSION: the OLD selector missed the legacy dash-region host", () => {
    // `%.s3.%.amazonaws.com/%` was the selector before this change, and it is
    // NARROWER than the host predicate — it cannot match `…s3-us-west-2…`. Rows
    // in that shape were invisible to the rewrite AND absent from its
    // "bare-S3 remaining" line, i.e. the exact number the lockdown
    // precondition trusts would have read clean while they persisted.
    const OLD = "%.s3.%.amazonaws.com/%";
    const dashHost = "https://auto-ugc-videos.s3-us-west-2.amazonaws.com/thumbs/x.jpg";
    expect(classifyMediaUrl(dashHost, CDN).kind).toBe("rewritable");
    expect(likeMatches(OLD, dashHost, "ILIKE")).toBe(false);
    expect(likeMatches(BARE_CANDIDATE_LIKE, dashHost, BARE_CANDIDATE_LIKE_OPERATOR)).toBe(
      true,
    );
  });

  it("REGRESSION: a case-SENSITIVE selector would miss an uppercase host", () => {
    // URL hostnames are case-insensitive, Postgres LIKE is not. Pairing the
    // pattern with plain LIKE strands rows the classifier calls rewritable.
    const upper = `https://${BUCKET_HOST.toUpperCase()}/thumbs/z.jpg`;
    expect(classifyMediaUrl(upper, CDN).kind).toBe("rewritable");
    expect(likeMatches(BARE_CANDIDATE_LIKE, upper, "LIKE")).toBe(false);
    expect(likeMatches(BARE_CANDIDATE_LIKE, upper, "ILIKE")).toBe(true);
    expect(BARE_CANDIDATE_LIKE_OPERATOR).toBe("ILIKE");
  });

  it("IDEMPOTENCE: rewriteToCdn is a fixed point after one application", () => {
    for (const f of FIXTURES) {
      if (f.value == null) continue;
      const once = rewriteToCdn(f.value, CDN);
      const twice = rewriteToCdn(once, CDN);
      const thrice = rewriteToCdn(twice, CDN);
      expect(twice, `${f.name} changed on the 2nd pass`).toBe(once);
      expect(thrice, `${f.name} changed on the 3rd pass`).toBe(once);
    }
  });

  it("IDEMPOTENCE: a rewritten value re-classifies as already-cdn, never rewritable", () => {
    for (const f of FIXTURES.filter((x) => x.kind === "rewritable")) {
      const once = rewriteToCdn(f.value as string, CDN);
      expect(classifyMediaUrl(once, CDN).kind, f.name).toBe("already-cdn");
    }
  });

  it("NON-REWRITABLE values are returned byte-identical, not normalised", () => {
    for (const f of FIXTURES.filter((x) => x.kind !== "rewritable" && x.value != null)) {
      expect(rewriteToCdn(f.value as string, CDN), f.name).toBe(f.value);
    }
  });

  it("NO INVENTED HOSTS: every rewrite lands on the CDN origin", () => {
    for (const f of FIXTURES.filter((x) => x.kind === "rewritable")) {
      const to = toCdnUrl(f.value as string, CDN);
      expect(to, f.name).not.toBeNull();
      expect(new URL(to as string).host, f.name).toBe(new URL(CDN).host);
    }
  });

  it("a hostile stored value cannot redirect the rewrite to a foreign origin", () => {
    // `new URL()` normalises `..` segments, so no traversal can escape the
    // origin we concatenate onto.
    const hostile = `https://${BUCKET_HOST}/../../evil.com/x.jpg`;
    const to = toCdnUrl(hostile, CDN);
    expect(to).toBe(`${CDN}/evil.com/x.jpg`);
    expect(new URL(to as string).host).toBe("media.rippleugc.com");
  });
});

describe("agreement with the RUNTIME read-repair (lib/storage-url)", () => {
  /**
   * `normalizeStoredMediaUrl` heals a bare-bucket URL on the way OUT of the
   * database; this script heals it IN the database. Where both act, they must
   * produce the same string — otherwise a healed read and a rewritten row would
   * point at different URLs.
   */
  it("produces byte-identical output for every rewritable fixture", () => {
    const prev = process.env.MEDIA_CDN_URL;
    process.env.MEDIA_CDN_URL = CDN;
    try {
      for (const f of FIXTURES.filter((x) => x.kind === "rewritable")) {
        expect(normalizeStoredMediaUrl(f.value as string), f.name).toBe(
          toCdnUrl(f.value as string, CDN),
        );
      }
    } finally {
      if (prev === undefined) delete process.env.MEDIA_CDN_URL;
      else process.env.MEDIA_CDN_URL = prev;
    }
  });

  it("DIVERGES deliberately on query/fragment values — the script is stricter", () => {
    const prev = process.env.MEDIA_CDN_URL;
    process.env.MEDIA_CDN_URL = CDN;
    try {
      // At READ time, carrying the query/fragment through is harmless and
      // strictly better than serving a dead bare-bucket URL. At WRITE time we
      // refuse: the value did not come from `getPublicUrl`, so we cannot know
      // that the query/fragment is not load-bearing, and a bad UPDATE is
      // permanent in a way a bad read is not.
      const withQuery = `https://${BUCKET_HOST}/thumbs/a.jpg?versionId=abc`;
      expect(normalizeStoredMediaUrl(withQuery)).toBe(
        `${CDN}/thumbs/a.jpg?versionId=abc`,
      );
      expect(toCdnUrl(withQuery, CDN)).toBeNull();

      const withHash = `https://${BUCKET_HOST}/thumbs/a.jpg#part2.jpg`;
      expect(normalizeStoredMediaUrl(withHash)).toBe(`${CDN}/thumbs/a.jpg#part2.jpg`);
      expect(toCdnUrl(withHash, CDN)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.MEDIA_CDN_URL;
      else process.env.MEDIA_CDN_URL = prev;
    }
  });

  it("both refuse a presigned URL — the signature must survive", () => {
    const prev = process.env.MEDIA_CDN_URL;
    process.env.MEDIA_CDN_URL = CDN;
    try {
      const signed = `https://${BUCKET_HOST}/u1/v.mp4?X-Amz-Signature=deadbeef`;
      expect(normalizeStoredMediaUrl(signed)).toBe(signed);
      expect(toCdnUrl(signed, CDN)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.MEDIA_CDN_URL;
      else process.env.MEDIA_CDN_URL = prev;
    }
  });
});

describe("redactMediaUrlForLog — samples must never carry credentials", () => {
  it("strips the query of a presigned URL but names the parameters", () => {
    // Modelled on the REAL SapientScan.videoUrl row that leaked into an audit
    // log: X-Amz-Credential embeds a live AWS access key ID.
    const signed =
      `https://${BUCKET_HOST}/sapient/u1/1782079254919-y2buas.mov` +
      "?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD" +
      "&X-Amz-Credential=AKIAEXAMPLEKEYID123%2F20260621%2Fus-east-1%2Fs3%2Faws4_request" +
      "&X-Amz-Date=20260621T220054Z&X-Amz-Expires=3600" +
      "&X-Amz-Signature=2abb585ad791344338c496e38c922bdde63405a3365386bb2c2fffdd91&x-id=GetObject";
    const out = redactMediaUrlForLog(signed);

    expect(out).not.toContain("AKIAEXAMPLEKEYID123");
    expect(out).not.toContain("2abb585ad791344338c496e38c922bdde63405a3365386bb2c2fffdd91");
    expect(out).not.toMatch(/AKIA[0-9A-Z]{8,}/);
    // Still diagnosable: host, key path and WHICH params were present survive.
    expect(out).toContain(BUCKET_HOST);
    expect(out).toContain("/sapient/u1/1782079254919-y2buas.mov");
    expect(out).toContain("X-Amz-Signature");
    expect(out).toContain("<redacted:");
  });

  it("leaves an unsigned URL fully intact — nothing to hide", () => {
    const plain = `https://${BUCKET_HOST}/inspiration/example-videos/abc123.jpg`;
    expect(redactMediaUrlForLog(plain)).toBe(plain);
  });

  it("redacts a fragment too", () => {
    expect(redactMediaUrlForLog(`https://${BUCKET_HOST}/a.jpg#secret`)).toBe(
      `https://${BUCKET_HOST}/a.jpg#<redacted>`,
    );
  });

  it("truncates rather than echoing a malformed value (log lines land here)", () => {
    const logLine = `Published OK but failed: ${"x".repeat(500)}`;
    const out = redactMediaUrlForLog(logLine, 40);
    expect(out.length).toBeLessThanOrEqual(41); // 40 + the ellipsis
    expect(out.endsWith("…")).toBe(true);
  });

  it("does not truncate a short malformed value", () => {
    expect(redactMediaUrlForLog("[SENSITIVE]/inspiration/a.jpg")).toBe(
      "[SENSITIVE]/inspiration/a.jpg",
    );
  });

  it("caps an absurdly long but VALID url as well", () => {
    const long = `https://${BUCKET_HOST}/${"k".repeat(500)}.jpg`;
    const out = redactMediaUrlForLog(long, 80);
    expect(out.length).toBeLessThanOrEqual(81);
    expect(out.endsWith("…")).toBe(true);
  });

  it("never leaks a credential for ANY fixture in the table", () => {
    for (const f of FIXTURES) {
      if (f.value == null) continue;
      const out = redactMediaUrlForLog(f.value);
      expect(out, f.name).not.toMatch(/X-Amz-Signature=[^&\s]/);
      expect(out, f.name).not.toMatch(/X-Amz-Credential=[^&\s]/);
    }
  });
});

describe("resolveCdnOriginOrDefault — the read-only reporters' resolver", () => {
  it("falls back to the canonical CDN host when the var is UNSET", () => {
    expect(resolveCdnOriginOrDefault(undefined)).toBe(`https://${MEDIA_CDN_HOST}`);
    expect(resolveCdnOriginOrDefault(null)).toBe(`https://${MEDIA_CDN_HOST}`);
  });

  it("derives that default from lib/storage-url, not a pasted copy", () => {
    // If the CDN ever moves, MEDIA_CDN_HOST is the single place to change it.
    // A hardcoded "https://media.rippleugc.com" here would silently keep the
    // reporters pointed at the old host after that edit.
    expect(resolveCdnOriginOrDefault(undefined)).toBe(`https://${MEDIA_CDN_HOST}`);
    expect(MEDIA_CDN_HOST).not.toContain("/");
  });

  it("prefers an explicitly-set valid origin over the default", () => {
    expect(resolveCdnOriginOrDefault("https://cdn.example.com/")).toBe(
      "https://cdn.example.com",
    );
  });

  it("REJECTS [SENSITIVE] instead of letting it win a truthiness check", () => {
    // THE regression. The replaced code was
    //   process.env.MEDIA_CDN_URL?.trim().replace(/\/+$/, "") || "https://…"
    // and `"[SENSITIVE]"` is truthy, so it beat the fallback and became the
    // origin every row was classified against — the same shape that put
    // "[SENSITIVE]/inspiration/…" into 1,018 production rows.
    expect(() => resolveCdnOriginOrDefault("[SENSITIVE]")).toThrow(
      /not a valid absolute URL/,
    );
  });

  it("rejects the other truthy-but-wrong values, rather than defaulting", () => {
    expect(() => resolveCdnOriginOrDefault("mediacdn")).toThrow(
      /not a valid absolute URL/,
    );
    expect(() => resolveCdnOriginOrDefault("http://media.rippleugc.com")).toThrow(
      /must be https/,
    );
    expect(() => resolveCdnOriginOrDefault("https://localhost")).toThrow(
      /dotted public hostname/,
    );
    expect(() =>
      resolveCdnOriginOrDefault(
        "https://auto-ugc-videos.s3.us-east-1.amazonaws.com",
      ),
    ).toThrow(/migrating AWAY from/);
  });

  it("treats an explicitly BLANK value as an error, not as unset", () => {
    // `??` not `||`: someone who set the var to "" made a mistake worth
    // surfacing, and silently defaulting would hide it.
    expect(() => resolveCdnOriginOrDefault("")).toThrow(/MEDIA_CDN_URL is not set/);
    expect(() => resolveCdnOriginOrDefault("   ")).toThrow(/MEDIA_CDN_URL is not set/);
  });

  it("produces an origin the classifier actually accepts", () => {
    // End-to-end: the default must be usable, not merely well-formed.
    const origin = resolveCdnOriginOrDefault(undefined);
    expect(
      classifyMediaUrl(`https://${BUCKET_HOST}/thumbs/a.jpg`, origin),
    ).toEqual({ kind: "rewritable", to: `${origin}/thumbs/a.jpg` });
    expect(classifyMediaUrl(`${origin}/thumbs/a.jpg`, origin).kind).toBe("already-cdn");
  });
});

describe("resolveRunMode — the safe mode must be sayable out loud", () => {
  // The real argv shape: node, script path, then flags. Every case includes
  // that prefix so the parser cannot pass by accidentally ignoring position.
  const ARGV = (...flags: string[]) => ["node", "/x/rewrite.ts", ...flags];

  it("defaults to dry-run when neither flag is present", () => {
    expect(resolveRunMode(ARGV())).toBe("dry-run");
  });

  it("returns dry-run for an EXPLICIT --dry-run", () => {
    expect(resolveRunMode(ARGV("--dry-run"))).toBe("dry-run");
  });

  it("returns apply for --apply", () => {
    expect(resolveRunMode(ARGV("--apply"))).toBe("apply");
  });

  it("REFUSES both rather than picking a winner", () => {
    // Whichever precedence you choose, one operator gets the opposite of what
    // they asked for — silently writing 14k rows, or silently writing none.
    expect(() => resolveRunMode(ARGV("--dry-run", "--apply"))).toThrow(
      /mutually exclusive/,
    );
    expect(() => resolveRunMode(ARGV("--apply", "--dry-run"))).toThrow(
      /mutually exclusive/,
    );
  });

  it("is unaffected by the other options, in any order", () => {
    expect(resolveRunMode(ARGV("--concurrency=24", "--dry-run", "--limit=10"))).toBe(
      "dry-run",
    );
    expect(resolveRunMode(ARGV("--table=TrendVideo", "--apply"))).toBe("apply");
  });

  it("does not treat a look-alike argument as a mode flag", () => {
    // A prefix/suffix match would make `--apply-later` or `--no-dry-run` flip
    // the mode. Exact-token comparison is the contract.
    expect(resolveRunMode(ARGV("--apply-later"))).toBe("dry-run");
    expect(resolveRunMode(ARGV("--no-apply"))).toBe("dry-run");
    expect(resolveRunMode(ARGV("--dry-run=false"))).toBe("dry-run");
    expect(resolveRunMode(ARGV("--table=--apply"))).toBe("dry-run");
  });
});

describe("validateCdnOrigin — the guard that stops a no-op 'successful' run", () => {
  it("accepts the production origin unchanged", () => {
    expect(validateCdnOrigin(CDN)).toBe(CDN);
  });

  it("strips trailing slashes so the concatenation cannot double up", () => {
    expect(validateCdnOrigin(`${CDN}///`)).toBe(CDN);
    expect(validateCdnOrigin(`  ${CDN}/  `)).toBe(CDN);
  });

  it("allows a path prefix", () => {
    expect(validateCdnOrigin("https://media.rippleugc.com/assets")).toBe(
      "https://media.rippleugc.com/assets",
    );
  });

  it("rejects unset / blank rather than rewriting rows to nothing", () => {
    expect(() => validateCdnOrigin(undefined)).toThrow(/MEDIA_CDN_URL is not set/);
    expect(() => validateCdnOrigin(null)).toThrow(/MEDIA_CDN_URL is not set/);
    expect(() => validateCdnOrigin("")).toThrow(/MEDIA_CDN_URL is not set/);
    expect(() => validateCdnOrigin("   ")).toThrow(/MEDIA_CDN_URL is not set/);
    // A lone "/" trims to "" once trailing slashes are stripped.
    expect(() => validateCdnOrigin("/")).toThrow(/MEDIA_CDN_URL is not set/);
  });

  it("rejects the [SENSITIVE] placeholder that corrupted 1,018 rows", () => {
    expect(() => validateCdnOrigin("[SENSITIVE]")).toThrow(/not a valid absolute URL/);
  });

  it("rejects a bare hostname with no scheme", () => {
    expect(() => validateCdnOrigin("media.rippleugc.com")).toThrow(
      /not a valid absolute URL/,
    );
  });

  it("rejects non-https schemes", () => {
    expect(() => validateCdnOrigin("http://media.rippleugc.com")).toThrow(
      /must be https/,
    );
    expect(() => validateCdnOrigin("s3://auto-ugc-videos")).toThrow(/must be https/);
  });

  it("rejects a dotless host no public fetcher can resolve", () => {
    expect(() => validateCdnOrigin("https://localhost")).toThrow(/dotted public hostname/);
  });

  it("REFUSES the bare bucket host — the whole point is to migrate AWAY from it", () => {
    expect(() => validateCdnOrigin(`https://${BUCKET_HOST}`)).toThrow(
      /migrating AWAY from/,
    );
    expect(() =>
      validateCdnOrigin("https://auto-ugc-videos.s3-us-west-2.amazonaws.com"),
    ).toThrow(/migrating AWAY from/);
    expect(() => validateCdnOrigin("https://s3.us-east-1.amazonaws.com")).toThrow(
      /migrating AWAY from/,
    );
  });
});
