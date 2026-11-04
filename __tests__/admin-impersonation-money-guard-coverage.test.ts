/**
 * COVERAGE — every route.ts under app/api that WRITES a money/plan-state
 * field (a payment amount, a pay-rate config, a plan/tier, credits, a payout
 * override) must call `guardAdminImpersonation()` in the SAME exported HTTP
 * verb handler that performs the write. An admin "viewing as" a user must
 * never be able to move that user's money — see lib/admin/impersonation.ts.
 *
 * `lib/connected-account/__tests__/campaign-bind-guard-coverage.test.ts`
 * (added by a peer partway through this task, landed via a forward-merge —
 * it did not exist yet when this file was started) is the sibling precedent
 * for the same class of invariant ("every writer of a specific field asks a
 * specific question"), and its docblock states the exact lesson this
 * scanner follows:
 *
 *   "Reads the mutation's WRITE PAYLOAD, not a character window. The window
 *   version reported three false positives."
 *
 * Reconciled against it: both scanners (a) isolate the mutation call's
 * balanced-brace payload rather than matching within N characters of the
 * call site, and (b) check EVERY payload key a Prisma call can carry
 * (`data:` for create/update/updateMany/createMany; `create:` + `update:`
 * for upsert, which has no top-level `data:`) — the sibling's `PAYLOAD_KEY`
 * regex and this file's payload-key loop do the same thing. This file goes
 * one isolation level further: the sibling scores a WHOLE FILE as a
 * "writer" (any occurrence anywhere), while an admin-impersonation guard is
 * per-HTTP-verb (GET must stay unguarded; only the mutating verb needs it),
 * so this scanner first isolates each exported verb's OWN function body via
 * balanced-brace extraction, then runs the payload-key check only inside
 * that verb's body — a guard on a sibling verb in the same file can't
 * satisfy a different verb's requirement.
 *
 * Comments are stripped first so an explanatory comment mentioning a money
 * field name can't itself trip the detector.
 *
 * ROUTE-EXPORT SHAPES — this repo has two, and both are scanned:
 *   1. `export async function POST(...) { ... }` — the direct form.
 *   2. `export const POST = routeHandler("name", handlerFn);` (or an inline
 *      `routeHandler("name", async (req, ctx) => { ... })`) — the wrapped
 *      form, ~186 of ~591 route files. A scanner that only recognizes shape
 *      1 is blind to a third of the tree, which is exactly the eleventh-
 *      route hole this test exists to close — the hole would be a MONEY
 *      route added in shape 2 sailing through silently. Both are resolved
 *      to the same verb-body text before the money check runs.
 *
 * Adding an eleventh unguarded money route — in either export shape — fails
 * this test, not a human doing a manual sweep.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import { CHARGEABLE_SCHEDULE_ORIGINS } from "@/lib/scheduling/hooks";

/** Field names that mean "this write moves money or changes plan/pay state". */
const MONEY_FIELDS = [
  "paymentPerVideo",
  "cpmRate",
  "cpmTiers",
  "cpmCapViews",
  "cpmViewUnit",
  "cpmMode",
  "cpmMinViews",
  "basePayMinViews",
  "viewBonuses",
  "viewBonusMode",
  "tierEvaluationMode",
  "budgetCap",
  "retainerAmount",
  "retainerEnabled",
  "flatRateAmount",
  "flatRateEnabled",
  "manualEarningsOverride",
  "overrideSource",
  "overrideOriginalCents",
  "paymentOverride",
  "amount",
  "plan",
  "stripeSubscriptionId",
  "credits",
  "payCycleFrequency",
  "payCycleAnchorDay",
  "payCycleAnchorWeekday",
  "payCycleAnchorDays",
  "cyclePayoutMode",
  "maturityWindowDays",
] as const;

/**
 * `delete`/`deleteMany` calls carry no `data:` payload — the model itself IS
 * the money-moving thing (deleting a pay override resets pay to defaults;
 * deleting a Payment row erases a payout obligation).
 */
const MONEY_MODELS_FOR_DELETE = ["payment", "creatorPaymentOverride"];

/**
 * Routes that legitimately write a MONEY_FIELDS field with NO user session
 * to act on behalf of — no admin act-as is possible here, so the guard would
 * be a no-op (or actively wrong for a route the admin panel itself runs).
 * Every entry needs a one-line reason, mirroring the precedent set by
 * ALLOWED_APP_TO_WORKER in __tests__/architecture-invariants.test.ts.
 */
const EXEMPTIONS: Record<string, string> = {
  "app/api/stripe/webhook/route.ts":
    "Stripe server-to-server webhook — no session, no act-as possible",
  "app/api/admin/impersonate/route.ts":
    "starts admin act-as itself — guarding it would block admins from acting as anyone",
  "app/api/admin/campaigns/group/route.ts":
    "requireAdmin, not a user session — admin-console action, always runs as the real admin (lib/admin/impersonation.ts: admin routes never swap identity)",
  "app/api/admin/invoices/route.ts":
    "requireAdmin, not a user session — admin-console action, always runs as the real admin",
  "app/api/admin/invoices/[id]/route.ts":
    "requireAdmin, not a user session — admin-console action, always runs as the real admin",
};

const APP_API_ROOT = join(process.cwd(), "app/api");

function walkRouteFiles(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      walkRouteFiles(full, out);
    } else if (name === "route.ts") {
      out.push(full);
    }
  }
  return out;
}

const rel = (f: string) => f.replace(process.cwd() + "/", "");

/** Strip block + line comments so a rule never matches its own explanation. */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Extract a balanced `{...}` literal starting at/after `start`. Not a window. */
function extractBalancedBraces(src: string, start: number): string | null {
  const open = src.indexOf("{", start);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

/** Extract a balanced `(...)` starting exactly at `openIdx` (must be "("). */
function extractBalancedParens(
  src: string,
  openIdx: number,
): { text: string; end: number } | null {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return { text: src.slice(openIdx, i + 1), end: i };
    }
  }
  return null;
}

/**
 * Resolve a bare identifier passed as `routeHandler("name", IDENT)` to the
 * body of its declaration elsewhere in the same file — either
 * `async function IDENT(...) { ... }` or `const IDENT = async (...) => {...}`
 * / `const IDENT = async function(...) { ... }`.
 */
function resolveNamedHandlerBody(src: string, ident: string): string | null {
  const declRe = new RegExp(
    `\\basync\\s+function\\s+${ident}\\s*\\(|\\bconst\\s+${ident}\\s*=\\s*async\\b`,
  );
  const m = declRe.exec(src);
  if (!m) return null;
  const parenStart = src.indexOf("(", m.index);
  if (parenStart === -1) return null;
  const params = extractBalancedParens(src, parenStart);
  if (!params) return null;
  return extractBalancedBraces(src, params.end + 1);
}

/** Every exported HTTP-verb function's OWN body text, keyed by verb. */
function extractVerbBodies(src: string): Record<string, string> {
  const bodies: Record<string, string> = {};

  // Shape 1: `export async function POST(...) { ... }`.
  const directRe = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = directRe.exec(src))) {
    const verb = m[1];
    const parenStart = m.index + m[0].length - 1; // index of the "("
    const params = extractBalancedParens(src, parenStart);
    if (!params) continue;
    const body = extractBalancedBraces(src, params.end + 1);
    if (body) bodies[verb] = (bodies[verb] ?? "") + body;
  }

  // Shape 2: `export const POST = routeHandler("name", handlerRef);` — the
  // second arg is either a bare identifier declared elsewhere in the file,
  // or an inline `async (...) => { ... }` / `async function(...) { ... }`.
  const wrappedRe =
    /export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*routeHandler\s*\(/g;
  while ((m = wrappedRe.exec(src))) {
    const verb = m[1];
    const openParen = m.index + m[0].length - 1;
    const call = extractBalancedParens(src, openParen);
    if (!call) continue;
    const inner = call.text.slice(1, -1); // drop the outer ( )

    // Split on the FIRST top-level comma — arg 1 is the name string, arg 2
    // (everything after) is the handler, whether identifier or inline fn.
    let depth = 0;
    let commaIdx = -1;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (c === "(" || c === "{" || c === "[") depth++;
      else if (c === ")" || c === "}" || c === "]") depth--;
      else if (c === "," && depth === 0) {
        commaIdx = i;
        break;
      }
    }
    if (commaIdx === -1) continue;
    const handlerExpr = inner.slice(commaIdx + 1).trim();

    const identMatch = /^([a-zA-Z_$][\w$]*)\s*,?\s*$/.exec(handlerExpr);
    let body: string | null;
    if (identMatch) {
      body = resolveNamedHandlerBody(src, identMatch[1]);
    } else {
      // Inline function expression — its own body is the first balanced
      // `{...}` within the handler expression text itself.
      body = extractBalancedBraces(handlerExpr, 0);
    }
    if (body) bodies[verb] = (bodies[verb] ?? "") + body;
  }

  // ⛳ ONE LEVEL OF DELEGATION, because the largest route in the tree uses it.
  // `app/api/posts/[id]/route.ts` exports
  // `PATCH = routeHandler("...", async (req, ctx) => { ... patchHandler(req,
  // ctx, receipt) ... })` — an INLINE wrapper that only calls the real handler
  // (it wraps it to settle a promotion-charge receipt on every exit). Shape 2
  // above resolves a BARE identifier but not a wrapper, so that verb's body
  // read as four lines of receipt plumbing and neither the money call nor the
  // guard was ever in view: the biggest spending door in the repo was invisible
  // to this scanner, which is precisely the vacuous-pass this file exists to
  // prevent.
  //
  // Scoped to identifiers ending in `Handler` — this repo's convention for the
  // function `routeHandler` wraps — so the inlining stays predictable rather
  // than dragging in every local helper a verb happens to call. `routeHandler`
  // itself is excluded; it is the wrapper, not a handler.
  for (const [verb, body] of Object.entries(bodies)) {
    const delegated = new Set<string>();
    const callRe = /\b([a-zA-Z_$][\w$]*Handler)\s*\(/g;
    let d: RegExpExecArray | null;
    while ((d = callRe.exec(body))) {
      if (d[1] !== "routeHandler") delegated.add(d[1]);
    }
    for (const ident of delegated) {
      const inner = resolveNamedHandlerBody(src, ident);
      if (inner && !body.includes(inner)) bodies[verb] += inner;
    }
  }

  return bodies;
}

/** Does this one verb's body write a money/plan field via a Prisma mutation? */
function touchesMoney(body: string): boolean {
  const callRe =
    /\b(?:prisma|tx)\.([a-zA-Z]+)\.(create|update|upsert|updateMany|createMany|delete|deleteMany)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(body))) {
    const [, model, method] = m;
    const openParen = m.index + m[0].length - 1;
    const call = extractBalancedParens(body, openParen);
    if (!call) continue;

    if (method === "delete" || method === "deleteMany") {
      if (MONEY_MODELS_FOR_DELETE.includes(model)) return true;
      continue;
    }

    // `upsert()` has no top-level `data:` — its write payload is split into
    // `create:` and `update:` sub-objects instead. Check every one of the
    // three payload keys (mirrors the shape validated by the sibling
    // lib/connected-account/__tests__/campaign-bind-guard-coverage.test.ts,
    // which iterates the SAME `data|create|update` key set for the same
    // reason).
    const payloadKeyRe = /\b(?:data|create|update)\s*:\s*\{/g;
    let k: RegExpExecArray | null;
    while ((k = payloadKeyRe.exec(call.text))) {
      const braceIdx = call.text.indexOf("{", k.index);
      const payload = extractBalancedBraces(call.text, braceIdx);
      if (!payload) continue;
      // Match as a KEY (`field:` / `field :`), never a bare token — a money
      // field name appearing on the VALUE side (e.g. `userPlan: user?.plan`,
      // writing an unrelated "plan"-shaped debug snapshot) must not count.
      if (MONEY_FIELDS.some((f) => new RegExp(`\\b${f}\\s*:`).test(payload))) {
        return true;
      }
    }
  }
  return false;
}

const ROUTE_FILES = walkRouteFiles(APP_API_ROOT);

describe("every money-writing route calls guardAdminImpersonation()", () => {
  it("scanned a plausible number of route files (guards the guard)", () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(50);
  });

  it("extracts verb bodies from BOTH export shapes (guards the guard)", () => {
    // A scanner that silently extracts zero bodies from the `routeHandler`
    // shape would pass the offenders check vacuously — it would never even
    // LOOK at ~186 files. Pin a floor on total verb bodies extracted across
    // the tree so that regression is loud, not silent.
    let total = 0;
    let wrappedShapeSeen = false;
    for (const file of ROUTE_FILES) {
      const src = stripComments(readFileSync(file, "utf8"));
      const bodies = extractVerbBodies(src);
      total += Object.keys(bodies).length;
      if (/export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*routeHandler\s*\(/.test(src)) {
        wrappedShapeSeen = true;
      }
    }
    expect(total).toBeGreaterThan(600);
    expect(wrappedShapeSeen).toBe(true);
  });

  it("no route writes a money/plan field from a verb body without the guard", () => {
    const offenders: string[] = [];
    for (const file of ROUTE_FILES) {
      const relPath = rel(file);
      if (EXEMPTIONS[relPath]) continue;
      const src = stripComments(readFileSync(file, "utf8"));
      const bodies = extractVerbBodies(src);
      for (const [verb, body] of Object.entries(bodies)) {
        if (touchesMoney(body) && !body.includes("guardAdminImpersonation()")) {
          offenders.push(`${relPath} ${verb}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * Helpers that WRITE a UGC deal's pay fields for the verb that calls them, so
 * part one's Prisma-payload check cannot see the write. The student's own PATCH
 * and a community coach's PATCH (owner 2026-11-03: the coach edits the
 * student's pay) both reach the money columns only through these.
 */
const PAY_WRITE_HELPERS: Record<string, string> = {
  applyCreatorDealPatch:
    "lib/campaigns/deal-write.ts — THE write path for every pay field of a creator's own UGC deal",
  applyMemberDealEdit:
    "lib/org/member-deal-edit.ts — a community coach's edit of a student's deal, pay included; calls applyCreatorDealPatch",
  createMemberDeal:
    "lib/org/member-deal-edit.ts — a community coach's new deal for a student, pay included; calls applyCreatorDealPatch",
  createMemberDealWithAccounts:
    "lib/org/member-deal-join.ts — the coach's create with pay and accounts in one request; calls createMemberDeal",
  joinMemberDeal:
    "lib/org/member-deal-join.ts — a community coach joins an open deal for a student with pay edits; calls finishJoinOpenCampaign",
};

describe("every route that writes deal pay through a helper calls guardAdminImpersonation()", () => {
  const doors: Array<{ door: string; guarded: boolean }> = [];
  for (const file of ROUTE_FILES) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const [verb, body] of Object.entries(extractVerbBodies(src))) {
      if (!Object.keys(PAY_WRITE_HELPERS).some((name) => new RegExp(`\\b${name}\\s*\\(`).test(body))) continue;
      doors.push({ door: `${rel(file)} ${verb}`, guarded: body.includes("guardAdminImpersonation()") });
    }
  }

  it("found the student's and the coach's deal PATCH (guards the guard)", () => {
    const seen = doors.map((d) => d.door);
    expect(seen).toContain("app/api/campaigns/[id]/route.ts PATCH");
    expect(seen).toContain("app/api/org/members/[creatorId]/deals/[campaignId]/route.ts PATCH");
    // The coach's "Add a UGC deal" popup: create with pay, and join with pay edits.
    expect(seen).toContain("app/api/org/members/[creatorId]/deals/route.ts POST");
    expect(seen).toContain("app/api/org/members/[creatorId]/deals/join/route.ts POST");
  });

  it("no pay-writing door is reachable in an admin act-as session", () => {
    expect(doors.filter((d) => !d.guarded).map((d) => d.door)).toEqual([]);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * PART TWO — THE DOORS THAT SPEND THROUGH A HELPER (QA cluster C4).
 *
 * Part one above asks "does this verb body write a money FIELD with Prisma".
 * That question is blind to the four doors the V2 hunt actually found
 * unguarded, because none of them touches a money column directly — each one
 * calls a domain helper that does:
 *
 *   boosted-rail-01                   POST /api/campaigns/boosted-picker
 *                                     → boostCampaign() (flips `fulfilment`,
 *                                       charges, one-way for the creator)
 *   boosted-rail-12                   POST /api/posts, PATCH /api/posts/[id]
 *                                     → the PREMIUM_POST debit, via the
 *                                       scheduling seam
 *   editing-assignment-10             POST /api/editor/requests/[id]/release
 *                                     → releaseEditRequestByEditor() (forfeits
 *                                       real pay and names the EDITOR as the
 *                                       actor on the issue, the earning and
 *                                       the notification)
 *   editing-delivery-and-money-out-01 POST /api/editor/withdrawals
 *                                     → requestEditorWithdrawal() (mints a
 *                                       payout request in the editor's name
 *                                       and pages the owner to pay it by hand)
 *
 * So this half asks the complementary question: does this verb body CALL a
 * spend / boost / release / withdraw helper. Same verb-body isolation, same
 * comment stripping, same balanced-brace extraction — only the predicate
 * differs.
 *
 * ⚠️ THE LINE IS "DOES IT COST", NOT "IS IT A WRITE", and
 * `createScheduledPostRow` is why the distinction had to be encoded rather
 * than asserted. Several of its origins are FREE by shape: `POST
 * /api/posts/batch-plan` (plain) and `POST /api/posts/draft` mint targetless,
 * unenqueued rows whose origins are absent from
 * `CHARGEABLE_SCHEDULE_ORIGINS`, and they stay deliberately unguarded — a
 * support admin staging files spends nothing, which is the rule
 * app/api/posts/batch-plan/route.ts's own confirm-door docblock states. So
 * this scanner reads the `origin:` out of each call and only demands the guard
 * for a CHARGEABLE one. A flat name match would have failed those two files
 * and been "fixed" by walling a free door.
 *
 * Adding a sixth spending door without the guard fails this test.
 * ═══════════════════════════════════════════════════════════════════════════
 */

/**
 * Helpers whose CALL is itself the money/authority move. Named individually,
 * with the reason, in the spirit of `EXEMPTIONS` above.
 */
const SPEND_HELPERS: Record<string, string> = {
  boostCampaign:
    "flips Campaign.fulfilment to BOOSTED and charges; the creator cannot undo it (admin-only un-boost, owner 2026-08-26)",
  requestEditorWithdrawal:
    "mints an EditorWithdrawalRequest in the editor's name and pages the owner to pay it by hand",
  releaseEditRequestByEditor:
    "forfeits EditorEarning pay and writes the EDITOR as actor on the issue, the earning and the notification",
  recordScheduledPostPublishable:
    "the PROMOTION SEAM — a deferred PREMIUM_POST debit falls due here",
};

/** `createScheduledPostRow`/`Rows` only spends for a chargeable origin. */
const SCHEDULED_ROW_CREATORS = [
  "createScheduledPostRow",
  "createScheduledPostRows",
] as const;

/**
 * The origins whose rows carry a charge. Imported, never re-listed — a new
 * chargeable origin arms this scanner automatically, which is the same
 * discipline `lib/scheduling/__tests__/charge-call-sites.test.ts` follows.
 */
const CHARGEABLE = new Set<string>([...CHARGEABLE_SCHEDULE_ORIGINS]);

/** Every spending helper this verb body calls, with the reason it counts. */
function spendCallsIn(body: string): string[] {
  const hits: string[] = [];

  for (const name of Object.keys(SPEND_HELPERS)) {
    if (new RegExp(`\\b${name}\\s*\\(`).test(body)) hits.push(name);
  }

  for (const name of SCHEDULED_ROW_CREATORS) {
    const callRe = new RegExp(`\\b${name}\\s*\\(`, "g");
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(body))) {
      const openParen = m.index + m[0].length - 1;
      const call = extractBalancedParens(body, openParen);
      if (!call) continue;
      const origin = /\borigin\s*:\s*["']([A-Z_]+)["']/.exec(call.text)?.[1];
      // An origin this scanner cannot read is treated as CHARGEABLE — fail
      // closed, exactly like the intent extractor in charge-call-sites.
      if (origin === undefined || CHARGEABLE.has(origin)) {
        hits.push(`${name}(origin:${origin ?? "unreadable"})`);
      }
    }
  }

  return hits;
}

describe("every spend/boost/release/withdraw door calls guardAdminImpersonation()", () => {
  const doors: Array<{
    route: string;
    verb: string;
    via: string[];
    guarded: boolean;
  }> = [];
  for (const file of ROUTE_FILES) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const [verb, body] of Object.entries(extractVerbBodies(src))) {
      const via = spendCallsIn(body);
      if (via.length === 0) continue;
      doors.push({
        route: rel(file),
        verb,
        via,
        guarded: body.includes("guardAdminImpersonation()"),
      });
    }
  }

  it("found the known spending doors (guards the guard)", () => {
    // Non-vacuity: if the extractor or the helper names drift, this scanner
    // would silently find nothing and pass. Pin the doors the C4 fix walled,
    // by route+verb.
    const seen = doors.map((d) => `${d.route} ${d.verb}`).sort();
    // 2026-10-21: the boost POST and boosted-picker POST doors were retired
    // (both answer 410 BOOSTED_RETIRED and spend nothing), so they left this list.
    for (const expected of [
      "app/api/editor/requests/[id]/release/route.ts POST",
      "app/api/editor/withdrawals/route.ts POST",
      "app/api/posts/route.ts POST",
      "app/api/posts/[id]/route.ts PATCH",
    ]) {
      expect(seen).toContain(expected);
    }
  });

  it("the FREE staging doors are correctly not counted (guards the guard)", () => {
    // The other half of non-vacuity: a scanner that flagged these would be
    // "fixed" by walling a door that costs nothing, which is the opposite of
    // the ruling in app/api/posts/batch-plan/route.ts's confirm-door docblock.
    const seen = doors.map((d) => `${d.route} ${d.verb}`);
    expect(seen).not.toContain("app/api/posts/draft/route.ts POST");
    expect(seen).not.toContain("app/api/posts/batch-plan/route.ts POST");
  });

  it("no spending door is reachable in an admin act-as session", () => {
    const offenders = doors
      .filter((d) => !d.guarded)
      .map((d) => `${d.route} ${d.verb} — spends via ${d.via.join(", ")}`);
    expect(offenders).toEqual([]);
  });
});
