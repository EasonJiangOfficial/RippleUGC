/**
 * lib/log-redact.ts + lib/exec-file.ts.
 *
 * The incident (2026-10-23, Railway Scheduler-Poster): a failed ffprobe was
 * logged whole, presigned S3 URL and all, which printed the AWS access key id
 * and a live signature. These tests pin that a child-process failure carrying
 * a presigned URL leaves the process with neither — in the log line, in the
 * BullMQ failedReason / stacktrace, and in util.inspect of the error.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { inspect } from "node:util";
import { Job } from "bullmq";
import { redactError, redactLogText } from "@/lib/log-redact";
import { execFileAsync } from "@/lib/exec-file";

const KEY_ID = "AKIAABCDEFGHIJKLMNOP";
const SIG = "0f".repeat(32);
const PRESIGNED =
  "https://auto-ugc-123-us-east-1-an.s3.us-east-1.amazonaws.com/user_1/video_1.mp4" +
  "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
  `&X-Amz-Credential=${KEY_ID}%2F20261023%2Fus-east-1%2Fs3%2Faws4_request` +
  "&X-Amz-Date=20261023T120000Z&X-Amz-Expires=1800&X-Amz-SignedHeaders=host" +
  `&X-Amz-Signature=${SIG}`;
const BASE = "https://auto-ugc-123-us-east-1-an.s3.us-east-1.amazonaws.com/user_1/video_1.mp4";

function expectClean(text: string | undefined) {
  expect(text ?? "").not.toContain("X-Amz-Credential=");
  expect(text ?? "").not.toContain("X-Amz-Signature=");
  expect(text ?? "").not.toContain(KEY_ID);
  expect(text ?? "").not.toContain(SIG);
}

describe("redactLogText", () => {
  it("drops the query of a presigned S3 URL and keeps scheme://host/path", () => {
    const out = redactLogText(`ffprobe -v error ${PRESIGNED}`);
    expect(out).toBe(`ffprobe -v error ${BASE}?[redacted]`);
  });

  it("leaves a URL without signing params untouched", () => {
    const plain = "see https://www.tiktok.com/@user/video/123?lang=en&is_from_webapp=1 for details";
    expect(redactLogText(plain)).toBe(plain);
    expect(redactLogText("no urls here")).toBe("no urls here");
  });

  it("masks AWS access key ids anywhere in the text (AKIA and ASIA)", () => {
    const out = redactLogText(`key=${KEY_ID} session=ASIAZZZZYYYYXXXXWWWW done`);
    expect(out).toBe("key=AKIA[redacted] session=ASIA[redacted] done");
  });

  it("redacts every URL in a multi-URL line", () => {
    const line = `copy ${PRESIGNED} -> ${PRESIGNED.replace("video_1", "video_2")}, keep https://example.com/a?b=1`;
    const out = redactLogText(line);
    expectClean(out);
    expect(out).toBe(
      `copy ${BASE}?[redacted] -> ${BASE.replace("video_1", "video_2")}?[redacted], keep https://example.com/a?b=1`,
    );
  });

  it("catches signing params that are URL-encoded, including a URL nested in another URL", () => {
    const nested = `https://proxy.example.com/fetch?u=${encodeURIComponent(PRESIGNED)}`;
    const out = redactLogText(`failed ${nested}`);
    expect(out).toBe("failed https://proxy.example.com/fetch?[redacted]");
    expectClean(out);
    expect(out).not.toContain("X-Amz-Signature%3D");
  });

  it("covers other signing schemes and stray X-Amz params outside a URL", () => {
    expect(redactLogText("https://storage.googleapis.com/b/o?GoogleAccessId=x&Expires=1&Signature=abc")).toBe(
      "https://storage.googleapis.com/b/o?[redacted]",
    );
    expect(redactLogText("https://cdn.example.com/v.mp4?sig=abc&e=1")).toBe(
      "https://cdn.example.com/v.mp4?[redacted]",
    );
    expect(redactLogText(`<CanonicalQueryString>X-Amz-Signature=${SIG}&x=1</CanonicalQueryString>`)).toBe(
      "<CanonicalQueryString>X-Amz-Signature=[redacted]&x=1</CanonicalQueryString>",
    );
  });

  it("strips inline basic-auth credentials from a URL", () => {
    expect(redactLogText("--proxy http://user1:p4ss_country-us@geo.example.com:12321 x")).toBe(
      "--proxy http://[redacted]@geo.example.com:12321 x",
    );
  });

  it("keeps trailing punctuation outside the redacted URL", () => {
    expect(redactLogText(`(${PRESIGNED}).`)).toBe(`(${BASE}?[redacted]).`);
  });

  // F1: a `[),.;:\]}]+$` trailing-punct regex backtracked quadratically —
  // 150k `)` took ~20 s, and /api/client-errors feeds unclipped text here.
  it("runs in linear time on a long run of punctuation inside a URL token", () => {
    const evil = "https://a.com/" + ")".repeat(200_000) + "x";
    const t0 = performance.now();
    expect(redactLogText(evil)).toBe(evil);
    expect(redactLogText(`${PRESIGNED}${").".repeat(100_000)}x`)).toContain(`${BASE}?[redacted]`);
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  // F3: the URL token used to swallow whatever followed it up to whitespace.
  it("keeps text glued on after a redacted query", () => {
    expect(redactLogText(`see(${PRESIGNED})and`)).toBe(`see(${BASE}?[redacted])and`);
    expect(redactLogText(`<${PRESIGNED}|Download>`)).toBe(`<${BASE}?[redacted]|Download>`);
    const two = `${PRESIGNED},${PRESIGNED.replace("video_1", "video_2")}`;
    expect(redactLogText(two)).toBe(`${BASE}?[redacted],${BASE.replace("video_1", "video_2")}?[redacted]`);
  });

  it("still drops trailing text that carries a signing param of its own", () => {
    const out = redactLogText(`${BASE}?X-Amz-Date=1&a=(1)&X-Amz-Signature=${SIG}`);
    expect(out).toBe(`${BASE}?[redacted]`);
  });

  // F2: third-party CDN signing params.
  it("redacts TikTok x-signature / x-expires and Instagram oh / oe signed URLs", () => {
    expect(redactLogText("https://v16.tiktokcdn.com/a.mp4?x-expires=1&x-signature=SECRETSIG")).toBe(
      "https://v16.tiktokcdn.com/a.mp4?[redacted]",
    );
    expect(redactLogText("https://scontent.cdninstagram.com/v/t.mp4?_nc_ht=x&oh=SECRETHASH&oe=ABC")).toBe(
      "https://scontent.cdninstagram.com/v/t.mp4?[redacted]",
    );
  });

  // F4: `policy=` is not a signing param on its own (CloudFront's Policy
  // always travels with Signature + Key-Pair-Id, which still match).
  it("leaves an unsigned URL with a generic policy= query alone", () => {
    expect(redactLogText("https://example.com/privacy?policy=terms")).toBe("https://example.com/privacy?policy=terms");
    expect(redactLogText("https://d1.cloudfront.net/v.mp4?Policy=eyJ&Signature=abc&Key-Pair-Id=K1")).toBe(
      "https://d1.cloudfront.net/v.mp4?[redacted]",
    );
  });

  // F5: credential shapes outside a URL query.
  it("masks SigV4 header signatures, header-form tokens, double-encoded params and glued key ids", () => {
    const header = `Authorization: AWS4-HMAC-SHA256 Credential=${KEY_ID}/20261023/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=${"ab".repeat(32)}`;
    const h = redactLogText(header);
    expect(h).not.toContain("ab".repeat(32));
    expect(h).not.toContain(KEY_ID);
    expect(h).toContain("Signature=[redacted]");
    expect(redactLogText("X-Amz-Security-Token: IQoJsecret")).toBe("X-Amz-Security-Token: [redacted]");
    expect(redactLogText(`a%2526X-Amz-Signature%253D${SIG}`)).not.toContain(SIG);
    expect(redactLogText(`${KEY_ID}X trailing`)).not.toContain(KEY_ID);
  });
});

describe("redactError", () => {
  it("redacts message, stack, cmd, stderr, stdout and spawnargs in place, keeping class and code", () => {
    const err = Object.assign(new TypeError(`Command failed: ffprobe ${PRESIGNED}`), {
      code: 1,
      cmd: `ffprobe ${PRESIGNED}`,
      stderr: `${PRESIGNED}: Server returned 403 Forbidden`,
      stdout: JSON.stringify({ format: { filename: PRESIGNED } }),
      spawnargs: ["-v", "error", PRESIGNED],
    });
    const same = redactError(err);
    expect(same).toBe(err);
    expect(err).toBeInstanceOf(TypeError);
    expect(err.code).toBe(1);
    for (const v of [err.message, err.stack, err.cmd, err.stderr, err.stdout, ...err.spawnargs]) {
      expectClean(v);
    }
    expectClean(inspect(err));
  });

  // F8: nested errors and a URL TypeError's `input`.
  it("follows cause and AggregateError errors, and redacts a TypeError's input", () => {
    const typeErr = Object.assign(new TypeError("Invalid URL"), { input: PRESIGNED });
    const inner = new Error(`fetch ${PRESIGNED} failed`);
    const outer = new Error("upload failed", { cause: inner });
    const agg = new AggregateError([new Error(`a ${PRESIGNED}`), typeErr], "all failed");
    redactError(outer);
    redactError(agg);
    expectClean(inspect(outer));
    expectClean(inspect(agg));
    expect(typeErr.input).toBe(`${BASE}?[redacted]`);
  });

  it("survives a cause cycle", () => {
    const a = new Error(`x ${PRESIGNED}`) as Error & { cause?: unknown };
    const b = new Error("y", { cause: a });
    a.cause = b;
    expect(redactError(a)).toBe(a);
    expectClean(a.message);
  });

  it("passes non-objects through", () => {
    expect(redactError("x")).toBe("x");
    expect(redactError(null)).toBeNull();
  });
});

describe("execFileAsync (the redacting wrapper)", () => {
  afterEach(() => vi.restoreAllMocks());

  // A child that behaves like a failing ffprobe on a presigned URL: echoes the
  // URL on stderr, prints JSON naming it on stdout, exits non-zero.
  const FAKE_FFPROBE = [
    "-e",
    "const u = process.argv[1]; process.stderr.write(u + ': Server returned 403 Forbidden');" +
      "process.stdout.write(JSON.stringify({ format: { filename: u } })); process.exit(3);",
  ];

  async function failingRun(): Promise<Error & Record<string, unknown>> {
    try {
      await execFileAsync(process.execPath, [...FAKE_FFPROBE, PRESIGNED], { maxBuffer: 1024 * 1024 });
    } catch (err) {
      return err as Error & Record<string, unknown>;
    }
    throw new Error("expected the child to fail");
  }

  it("rejects with an error that carries no key id or signature anywhere", async () => {
    const err = await failingRun();
    expect(err.code).toBe(3);
    expect(err.message).toContain("Command failed:");
    expect(err.message).toContain(`${BASE}?[redacted]`);
    for (const v of [err.message, err.stack, err.cmd, err.stderr, err.stdout]) {
      expectClean(v as string);
    }
    expectClean(inspect(err));
  });

  it("is what the worker logs on failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await failingRun();
    // worker/filmstrip.ts's failed handler, verbatim shape.
    console.error(`[filmstrip] Job 42 failed:`, err.message);
    console.error("[filmstrip] durationSec write failed (ignored):", err);
    const logged = spy.mock.calls.map((args) => args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" "));
    for (const line of logged) expectClean(line);
  });

  it("is what BullMQ stores as failedReason and stacktrace", async () => {
    const err = await failingRun();
    let fields: { failedReason?: string; stacktrace?: string } = {};
    // The real Job.moveToFailed, with only its Redis I/O stubbed out.
    const job = Object.assign(Object.create(Job.prototype), {
      id: "42",
      name: "video-filmstrip",
      opts: { attempts: 1 },
      attemptsMade: 0,
      queue: {
        name: "video-filmstrip",
        opts: {},
        trace: async (_k: unknown, _op: unknown, _d: unknown, cb: (s?: unknown, m?: unknown) => unknown) => cb(),
      },
      scripts: {
        moveToFinishedKeys: [],
        moveToFailedArgs: (_job: unknown, _reason: unknown, _rm: unknown, _t: unknown, _f: unknown, f: typeof fields) => {
          fields = f;
          return [];
        },
        moveToFinished: async () => undefined,
      },
    }) as Job;
    await job.moveToFailed(err, "token");
    expect(job.failedReason).toContain("Command failed:");
    expectClean(job.failedReason);
    expectClean(fields.failedReason);
    expectClean(fields.stacktrace);
  });

  it("leaves a successful run's output untouched", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["-e", "process.stdout.write(process.argv[1])", PRESIGNED]);
    expect(stdout).toBe(PRESIGNED);
  });
});
