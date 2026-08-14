/**
 * lib/scheduling/__tests__/publish-enqueue-call-sites.test.ts
 *
 * ⛔ PERMANENT SENTINEL — EVERY PATH THAT CAN MAKE A POST PUBLISH IS ACCOUNTED
 * FOR AGAINST THE V2 DESTINATION SEAM.
 *
 * ═══ THE DEFECT THIS EXISTS TO PREVENT (D2) ════════════════════════════════
 * `resolvePublishDestination` was written with exactly ONE consumer
 * (`enqueueScheduledPublish`), and its docblock says so. But minting a
 * `publish-post` job is not something only that function does — FOUR other
 * production paths did it too, and none of them consulted the resolver:
 *
 *   • brand approve            (lib/messaging/index.ts)
 *   • release-from-hold        (app/api/posts/[id]/route.ts)
 *   • reschedule               (app/api/posts/[id]/route.ts)
 *   • managed dispatch         (lib/ultra/dispatch.ts)
 *
 * So a PRO/MAX post that spec Q4 routes to the staff Sheet auto-published
 * anyway, silently, the moment anyone approved / released / rescheduled it. The
 * reschedule case was worse than a bypass: its CAS claims on
 * `publishJobId: post.publishJobId`, and an ALREADY handed-off row has that
 * column NULL — so it matched, minted a job, and defeated both halves of the
 * double-post guard at once.
 *
 * Unit tests next door prove each SITE behaves once it has been wired. Nothing
 * in them proves that the set of sites is COMPLETE, and completeness is the
 * property that silently regresses: someone adds a sixth enqueue path, copies
 * the shape of an existing one, and a whole tier quietly starts auto-publishing
 * again with every other test green.
 *
 * ═══ SO THIS DERIVES THE SET FROM THE TREE ═════════════════════════════════
 * It walks the real source on disk for every `postQueue.add(… "publish-post" …)`
 * and requires each owning file to EITHER consult the seam (import
 * `resolvePublishDestination` or the `NOT_HANDED_OFF_WHERE` exclusion) OR be
 * named in {@link EXEMPT}, where each entry states its reason AND is verified
 * against the source rather than merely asserted. A file that is neither fails
 * with its own path in the message.
 *
 * ⚠️ COMMENTS ARE STRIPPED BEFORE MATCHING. This file's own subject matter is
 * discussed at length in comments across the tree (including in the exempt
 * file's justification), so a raw text scan would find "evidence" of the seam in
 * prose and pass vacuously. See the GUARDS THE GUARD block at the bottom.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SEARCH_DIRS = ["app", "lib", "worker"];
const SKIP_DIR = new Set(["node_modules", ".next", ".git", ".claude", "__tests__"]);

/**
 * Remove block + line comments and string/template contents that could contain
 * the tokens we search for. Deliberately crude but conservative: it can only
 * ever REMOVE potential evidence, so a stripped file that still matches is a
 * real match.
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIR.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(path.join(dir, entry.name));
      }
    }
  };
  for (const d of SEARCH_DIRS) walk(path.join(ROOT, d));
  return out;
}

/** Files whose STRIPPED source enqueues a `publish-post` job. */
function enqueueSites(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    const src = stripComments(fs.readFileSync(file, "utf8"));
    // `postQueue.add(` followed, within a short window, by the queue's job name.
    for (const m of src.matchAll(/postQueue\.add\s*\(/g)) {
      const window = src.slice(m.index!, m.index! + 200);
      if (/["']publish-post["']/.test(window)) {
        found.push(path.relative(ROOT, file));
        break;
      }
    }
  }
  return found.sort();
}

/** Does this file consult the destination seam in REAL code (not prose)? */
function consultsSeam(rel: string): boolean {
  const src = stripComments(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  return (
    /\bresolvePublishDestination\b/.test(src) || /\bNOT_HANDED_OFF_WHERE\b/.test(src)
  );
}

/**
 * The ONLY enqueue sites allowed not to consult the seam. Every entry carries
 * the reason AND a `verify` that re-derives it from source, so an exemption
 * cannot outlive the fact that justified it.
 */
const EXEMPT: Record<string, { why: string; verify: () => boolean }> = {
  "lib/ultra/dispatch.ts": {
    why:
      "DELIBERATE, owner-facing. Reachable only via isVaManagedFulfilmentActive, " +
      "which REQUIRES effectivePlan ∈ PRO-tier, and the post is not unattended " +
      "(a named VA, a grid slot, and PRE/POST VaWarmupTask rows keyed on THIS " +
      "publish time), so diverting it would be a redesign of the managed product " +
      "rather than a bug fix. ⛳ WHAT MAKES IT SAFE AND NOT MERELY LOUD: nothing " +
      "on this path is CHARGED for the premium rail, so no creator can pay for a " +
      "rail this auto-publish then fails to deliver. A managed post is created " +
      "HELD (not chargeable since `isChargeableScheduleIntent` requires " +
      "willPublish), and the only approval path that charges is " +
      "handleApprovalDecision's legacy branch, which managed posts never take. " +
      "The divergence is also made LOUD the moment the Sheet is configured.",
    verify: () => {
      const src = stripComments(
        fs.readFileSync(path.join(ROOT, "lib/ultra/dispatch.ts"), "utf8"),
      );
      // (1) OBSERVABLE. A silent exemption is the defect this whole file exists
      //     for: the file must still ask whether the Sheet is configured and say
      //     something when it is.
      const observable =
        /\bisHandoffSheetConfigured\s*\(/.test(src) && /console\.warn/.test(src);

      // (2) ⛳ FREE — the invariant the `why` actually rests on, re-derived from
      //     source rather than asserted in prose. Two halves, because either one
      //     alone would let the money back in:
      //
      //     (a) THIS path must not charge. A `recordScheduledPost*` call or a
      //         raw `debitCredits` here would mean the creator paid for the
      //         partner rail and then got auto-published over the API.
      const dispatchNeverCharges =
        !/\brecordScheduledPost\w*\s*\(/.test(src) && !/\bdebitCredits\w*\s*\(/.test(src);
      //     (b) the row that got here must not have been charged EARLIER. A
      //         managed post is held at creation, and the creation charge is
      //         gated on `willPublish` — so if that conjunct is ever dropped,
      //         every managed post starts paying for a rail it never receives.
      const heldRowsAreFree = /intent\.willPublish/.test(
        stripComments(fs.readFileSync(path.join(ROOT, "lib/scheduling/hooks.ts"), "utf8"))
          .split("export function isChargeableScheduleIntent")[1]
          ?.slice(0, 300) ?? "",
      );

      return observable && dispatchNeverCharges && heldRowsAreFree;
    },
  },
  "lib/queue.ts": {
    why:
      "enqueueRetryTarget enqueues a SINGLE-TARGET RETRY (`retryTargetId` set), " +
      "which worker/index.ts routes to retryPublishTarget BEFORE its own handoff " +
      "refusal — so the lock has to live in retryPublishTarget, and it does.",
    verify: () => {
      const src = stripComments(
        fs.readFileSync(path.join(ROOT, "lib/posts/retry-publish.ts"), "utf8"),
      );
      return /post\.publishHandoff/.test(src);
    },
  },
};

const SITES = enqueueSites();

describe("every publish-post enqueue site is accounted for against the V2 seam", () => {
  it("finds the real set of enqueue sites (a zero-site sweep would prove nothing)", () => {
    // Five production enqueue paths existed when D2 was found. If this drops to
    // near-zero the extractor has broken and every assertion below is worthless.
    expect(SITES.length, `found: ${SITES.join(", ")}`).toBeGreaterThanOrEqual(5);
    expect(SITES).toEqual(
      expect.arrayContaining([
        "app/api/posts/[id]/route.ts",
        "lib/messaging/index.ts",
        "lib/posts/recover-scheduled.ts",
        "lib/scheduling/enqueue.ts",
        "lib/ultra/dispatch.ts",
      ]),
    );
  });

  it("each site consults the destination seam, or is a VERIFIED exemption", () => {
    const unaccounted = SITES.filter(
      (rel) => !consultsSeam(rel) && !(rel in EXEMPT),
    );
    expect(
      unaccounted,
      "a path that enqueues a `publish-post` job without consulting " +
        "`resolvePublishDestination` (or the `NOT_HANDED_OFF_WHERE` exclusion). " +
        "A PRO/MAX post routed here auto-publishes to the platforms while spec Q4 " +
        "says a human must publish it — and if the row was ALREADY handed off, a " +
        "human publishes it too. Route it through lib/scheduling/destination.ts, " +
        "or add a justified entry to EXEMPT in this file.",
    ).toEqual([]);
  });

  it("every exemption's stated reason still holds in the source", () => {
    const stale = Object.entries(EXEMPT)
      .filter(([, e]) => !e.verify())
      .map(([rel, e]) => `${rel}: ${e.why}`);
    expect(
      stale,
      "an EXEMPT entry's justification no longer matches the code. An exemption " +
        "that outlives its reason is a silent bypass wearing a comment.",
    ).toEqual([]);
  });

  it("no exemption is claimed for a file that is not actually an enqueue site", () => {
    // Keeps EXEMPT from accumulating dead entries that make the set look
    // considered when it is only stale.
    const phantom = Object.keys(EXEMPT).filter((rel) => !SITES.includes(rel));
    expect(phantom).toEqual([]);
  });

  it("THE FOUR D2 SITES specifically are wired (or exempt) — named, not inferred", () => {
    // The four the audit named, pinned individually so a regression says WHICH.
    expect(consultsSeam("app/api/posts/[id]/route.ts")).toBe(true);
    expect(consultsSeam("lib/messaging/index.ts")).toBe(true);
    expect("lib/ultra/dispatch.ts" in EXEMPT).toBe(true);
    // ...and the two `app/api/posts/[id]/route.ts` sites are BOTH wired: the
    // file-level check above cannot tell one enqueue block from the other, so
    // count the resolver calls.
    const routeSrc = stripComments(
      fs.readFileSync(path.join(ROOT, "app/api/posts/[id]/route.ts"), "utf8"),
    );
    expect(
      [...routeSrc.matchAll(/resolvePublishDestination\s*\(/g)].length,
      "PATCH /api/posts/[id] resolves a destination in THREE places and each " +
        "needs its own: the two that mint a publish job (release-from-hold and " +
        "reschedule), plus the PROMOTION charge — which since 2026-08-12 is " +
        "priced from a resolved destination rather than from a second, private " +
        "derivation of premium-ness inside the credit seam",
    ).toBe(3);
  });
});

describe("GUARDS THE GUARD", () => {
  it("stripComments really removes prose that would otherwise be evidence", () => {
    // Without this, `consultsSeam` would pass on any file that merely MENTIONS
    // the resolver in a comment — including the exempt file, whose block comment
    // explains at length why it does not call it.
    const prose = `// we deliberately do not call resolvePublishDestination here\nconst x = 1;`;
    expect(/resolvePublishDestination/.test(prose)).toBe(true);
    expect(/resolvePublishDestination/.test(stripComments(prose))).toBe(false);
  });

  it("the exempt file's justification is a COMMENT and is not mistaken for a call", () => {
    // The concrete instance of the trap above, on the real file.
    const raw = fs.readFileSync(path.join(ROOT, "lib/ultra/dispatch.ts"), "utf8");
    expect(raw).toContain("resolvePublishDestination");
    expect(consultsSeam("lib/ultra/dispatch.ts")).toBe(false);
  });

  it("the site extractor really can fail to find a site", () => {
    const src = stripComments(`postQueue.add("engagement", {});`);
    const hits = [...src.matchAll(/postQueue\.add\s*\(/g)].filter((m) =>
      /["']publish-post["']/.test(src.slice(m.index!, m.index! + 200)),
    );
    expect(hits).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ ONE DECISION, THREADED — not three independent reads of a mutable plan
// ═══════════════════════════════════════════════════════════════════════════
// `ScheduleIntent.plan` existed for a long time with NO live caller passing it,
// so every layer fell through to its own database read: the creation charge
// used a `planUser` snapshot, the promotion seam reloaded, and
// `resolvePublishDestination` reloaded again. With stable inputs they agree —
// which is exactly why nothing ever went red — but a plan or trial transition
// landing between the reads splits them, and each split is a money bug:
//
//   · the premium debit commits, the destination then resolves to the free API
//     queue, and there is NO REFUND;
//   · the charge seam sees an ineligible plan and skips the debit while a later
//     read sees an eligible one — the post rides the paid partner rail UNBILLED;
//   · a downstream failure after charging leaves the refund re-reading a
//     downgraded plan, and IT SKIPS THE REFUND.
//
// The type cannot ask this question — `plan` is optional and MUST stay optional,
// because the Drive watch worker genuinely has no session and no `lib/plan.ts`.
// So the completeness claim is a source sweep, like every other sentinel here.
describe("the routing decision is resolved ONCE and threaded, not re-read per layer", () => {
  /** The object literal beginning at the first `{` at or after `from`. */
  function objectAt(src: string, from: number): string {
    const start = src.indexOf("{", from);
    expect(start, "no object literal after the call token").toBeGreaterThan(-1);
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error("unbalanced braces while extracting the call's object literal");
  }

  /**
   * Every `<call>(…{…})` literal in a file, comments already stripped.
   *
   * ⛳ RESOLVES A ONE-HOP BINDING (2026-08-13). `PATCH /api/posts/[id]` now
   * HOISTS its promotion intent — `const promotionIntent: ScheduleIntent = {…}`
   * — because the compensating refund has to be posted against the byte-identical
   * object the charge was posted against, and re-typing it would be the very
   * "two derivations, one delivery" split this whole describe block exists to
   * forbid. Without this hop the sweep would grab the NEXT `{` after the call
   * token (a following block) and assert against the wrong text — which is worse
   * than a miss: it can pass or fail for reasons unrelated to the intent.
   *
   * Deliberately ONE hop and no further. `const x = y` chains are not followed:
   * a sentinel that resolves arbitrarily far is a sentinel nobody can predict.
   */
  /**
   * ⛳ FOLLOW `{ ...base, … }` TO WHERE `base` WAS BUILT (2026-08-14).
   *
   * The identifier branch below already resolves `f(intent, …)` to the
   * `const intent = { … }` literal. A call site that adds ONE field to an
   * already-built intent — `f({ ...intent, tx }, …)`, which is how the PATCH
   * promotion charge hands the seam its transaction — is the same threading,
   * written differently, and a scan that stops at the spread reports the plan
   * as missing when it is right there in `intent`.
   *
   * So append the spread source's text rather than give up on it. This
   * STRENGTHENS the guard (the fields are still checked, at their real origin);
   * it does not admit a call site that threads nothing — a spread of an
   * identifier with no `const … = {` binding still resolves to nothing and the
   * field assertions still fail.
   */
  function withSpreadSources(src: string, lit: string, depth = 0): string {
    const spread = /^\{\s*\.\.\.\s*([A-Za-z_$][\w$]*)\b/.exec(lit);
    if (!spread || depth >= 3) return lit;
    const binding = new RegExp(`\\bconst ${spread[1]}\\b[^=]*=\\s*\\{`).exec(src);
    if (!binding) return lit;
    return lit + withSpreadSources(src, objectAt(src, binding.index), depth + 1);
  }

  function callLiterals(relPath: string, call: string): string[] {
    const src = stripComments(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
    const out: string[] = [];
    for (let i = src.indexOf(call); i !== -1; i = src.indexOf(call, i + 1)) {
      const argsAt = i + call.length;
      const ident = /^\s*([A-Za-z_$][\w$]*)\s*,/.exec(src.slice(argsAt, argsAt + 80));
      if (ident) {
        const binding = new RegExp(`\\bconst ${ident[1]}\\b[^=]*=\\s*\\{`).exec(src);
        expect(
          binding,
          `${relPath}: '${call}' is handed the identifier '${ident[1]}', but no ` +
            `'const ${ident[1]} = { … }' literal was found to resolve it`,
        ).not.toBeNull();
        out.push(withSpreadSources(src, objectAt(src, binding!.index)));
        continue;
      }
      out.push(withSpreadSources(src, objectAt(src, argsAt)));
    }
    return out;
  }

  // The two Vercel enqueue routes. Both ALREADY load the row owner for the
  // creation charge, so both can supply the decision and neither has an excuse
  // to let a downstream layer invent its own.
  it.each([
    "app/api/posts/route.ts",
    "app/api/videos/from-drive-batch/route.ts",
  ])("%s hands enqueueScheduledPublish the plan it charged against", (relPath) => {
    const calls = callLiterals(relPath, "enqueueScheduledPublish(");
    expect(calls.length, `${relPath} no longer enqueues — this sentinel is stale`).toBeGreaterThan(0);
    for (const lit of calls) {
      expect(
        lit,
        `${relPath}: the enqueue intent omits 'plan', so the promotion seam and ` +
          `resolvePublishDestination will each reload it and can disagree with ` +
          `the debit this request already posted`,
      ).toMatch(/plan:/);
    }
  });

  it("…and it is the SAME resolved value the creation charge used", () => {
    // Not two calls to `effectivePlan(planUser)` — ONE named binding, read once
    // and reused. Two evaluations of the same expression is still two reads if
    // someone later makes one of them lazy.
    for (const relPath of [
      "app/api/posts/route.ts",
      "app/api/videos/from-drive-batch/route.ts",
    ]) {
      const src = stripComments(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
      expect(src, `${relPath} should bind the decision once`).toMatch(
        /const requestEffectivePlan = planUser \? effectivePlan\(planUser\) : null/,
      );
      // Exactly one place derives it; everything else references the binding.
      const derivations = [...src.matchAll(/effectivePlan\(planUser\)/g)];
      expect(
        derivations.length,
        `${relPath} derives the effective plan ${derivations.length} times — ` +
          `it must be resolved once and threaded`,
      ).toBe(1);
    }
  });

  // PATCH /api/posts/[id] is where a BATCH-PLANNED row's deferred charge falls
  // due, and it holds all three reads in ONE request ~1,400 lines apart.
  it("PATCH /api/posts/[id] threads one memoised decision into every consumer", () => {
    const relPath = "app/api/posts/[id]/route.ts";
    const src = stripComments(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
    expect(src, "the per-request memo disappeared").toContain(
      "const requestEffectivePlan = async ()",
    );

    const consumers = [
      ...callLiterals(relPath, "resolvePublishDestination("),
      ...callLiterals(relPath, "recordScheduledPostPublishable("),
    ];
    expect(
      consumers.length,
      "neither the destination nor the promotion charge is called here any more",
    ).toBeGreaterThanOrEqual(3);
    for (const lit of consumers) {
      expect(lit).toMatch(/plan: await requestEffectivePlan\(\)/);
    }
  });

  it("⛳ the Drive watch WORKER threads it too, via the worker-safe mirror", () => {
    // The worker has no session, but it is NOT exempt: it already imports
    // `loadEffectivePlan` (lib/credits/effective-plan.ts — the Prisma-only
    // mirror of `effectivePlan`) and already uses it for the creation charge.
    // Its dispatch used to omit `plan` from the enqueue intent, so the same
    // three consumers each reloaded and could disagree.
    const worker = stripComments(
      fs.readFileSync(path.join(ROOT, "worker", "index.ts"), "utf8"),
    );
    const calls = (() => {
      const out: string[] = [];
      for (
        let i = worker.indexOf("enqueueScheduledPublish(");
        i !== -1;
        i = worker.indexOf("enqueueScheduledPublish(", i + 1)
      ) {
        out.push(objectAt(worker, i));
      }
      return out;
    })();
    expect(calls.length, "the worker no longer enqueues — this sentinel is stale").toBeGreaterThan(0);
    for (const lit of calls) {
      expect(lit).toMatch(/plan: await loadEffectivePlan\(/);
    }
    // ⚠️ And it must reach the plan through the MIRROR, never `lib/plan.ts`'s
    // `effectivePlan` — that module pulls next/server + next-auth, which is the
    // boundary ./import-boundary.test.ts exists to hold.
    expect(worker).toContain('from "@/lib/credits/effective-plan"');
    expect(worker).not.toMatch(/import \{[^}]*\beffectivePlan\b[^}]*\} from "@\/lib\/plan"/);
  });

  it("GUARDS THE GUARD: the literal extractor really can fail", () => {
    expect(objectAt("f({ a: 1, b: { c: 2 } });", 0)).toBe("{ a: 1, b: { c: 2 } }");
    // A literal with no `plan:` must NOT satisfy the assertions above.
    expect(objectAt("enqueueScheduledPublish({ intent: { userId: 'u' } })", 0)).not.toMatch(
      /plan:/,
    );
  });
});
