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
