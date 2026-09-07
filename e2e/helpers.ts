import { type Page, expect } from '@playwright/test';

// ─── Test user credentials (env vars with fallbacks) ────────────────────────

export const TEST_USER_EMAIL = process.env.TEST_USER_EMAIL || 'e2e-test@example.com';
export const TEST_USER_PASSWORD = process.env.TEST_USER_PASSWORD || 'TestPassword123!';
export const TEST_USER_NAME = process.env.TEST_USER_NAME || 'E2E Test User';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

/**
 * Where the `setup` project parks the signed-in browser state so every other
 * spec can reuse it instead of signing in again. See e2e/auth.setup.ts for the
 * rate limit that makes this mandatory rather than an optimisation.
 */
export const STORAGE_STATE = 'e2e/.auth/user.json';
export const ADMIN_STORAGE_STATE = 'e2e/.auth/admin.json';

/**
 * The brand and brand-linked-creator equivalents.
 *
 * ⚠️ ONE STATE PER IDENTITY, FOR THE SAME REASON THERE IS ONE FOR THE CREATOR.
 * `lib/auth/credentials.ts` rate-limits `login:<email>` to 10 attempts per 15
 * minutes, and it counts PER EMAIL — so the single creator state above did
 * nothing for `e2e/brand/**`, whose ~30 specs each signed in again as
 * `testbrand@rippleugc.com` in their own `beforeEach`. The eleventh onwards
 * were served "Too many attempts. Please try again later." on the login page,
 * which from inside a spec reads as a missing heading, not as a rate limit.
 * That is why the whole brand block looked like a seeding gap after the users
 * were seeded and still failed.
 */
export const BRAND_STORAGE_STATE = 'e2e/.auth/brand.json';
export const CREATOR_STORAGE_STATE = 'e2e/.auth/creator.json';

// ─── Unique email generator for registration tests ─────────────────────────

export function uniqueEmail(): string {
  const ts = Date.now();
  return `e2e-${ts}@test-autoposter.com`;
}

// ─── Email-code 2FA ─────────────────────────────────────────────────────────
//
// ⚠️ THE SUITE WAS DEAD, NOT PASSING, FROM THE DAY 2FA LANDED. `[setup]`,
// `[setup-brand]` and `[setup-creator]` all timed out waiting for `**/dashboard`
// while the app sat on the "Enter your code" screen, and 160 tests then reported
// `did not run`. The last GREEN run predates 2FA; the last run of any kind was
// 17 August. A suite that cannot sign in reports nothing about the product.
//
// `lib/email/two-factor.ts` sends the code on the request hot path through
// `sendEmailNow` (Resend → SES), so in a sealed lane it lands in the stub. The
// stub keeps every outbound email in full and serves them at `GET /qa/emails`.
//
// ⛔ NOT `/qa/recorded` — it truncates bodies at 800 characters and an email
// opens with ~2KB of inlined CSS, so the code is always past the cut.
// ⛔ NOT the `Idempotency-Key` header either. Delivery keys are opaque challenge
// identifiers. Parse the synthetic provider's email BODY, as a user would.

const QA_STUB_BASE = process.env.QA_STUB_BASE ?? 'http://localhost:4100';

/** HTML → readable text: drop <style>/<script> bodies, then all tags. */
function emailText(html: string): string {
  return html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The newest matching 6-digit authentication code emailed after `sentAfter`.
 *
 * Polled rather than read once: the code email is sent on the request hot path,
 * so it is normally already in the stub by the time the code screen paints, but
 * the send and the render are not ordered with respect to each other.
 */
async function fetchAuthEmailCode(email: string, sentAfter: number, subjectPattern: RegExp): Promise<string> {
  const deadline = Date.now() + 15_000;
  let seen = 0;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${QA_STUB_BASE}/qa/emails?to=${encodeURIComponent(email)}`,
    ).catch(() => null);
    if (res?.ok) {
      const { emails } = (await res.json()) as {
        emails: { at: string; subject: string | null; html: string | null }[];
      };
      seen = emails.length;
      // Newest first — a re-send within one spec must not hand back the old code.
      for (let i = emails.length - 1; i >= 0; i -= 1) {
        const mail = emails[i];
        if (Date.parse(mail.at) < sentAfter) break;
        if (!subjectPattern.test(mail.subject ?? '')) continue;
        const match = /\b(\d{6})\b/.exec(emailText(mail.html ?? ''));
        if (match) return match[1];
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Auth: no matching code email for ${email} at ${QA_STUB_BASE}/qa/emails ` +
      `within 15s (${seen} email(s) seen for that address). Is the stub up, and ` +
      `is this lane's QA_STUB_BASE the one the app is sending to?`,
  );
}

/** Read only the fresh verification code from the sealed email provider fixture. */
export async function fetchVerificationCode(email: string, sentAfter: number): Promise<string> {
  return fetchAuthEmailCode(email, sentAfter, /verification code/i);
}

/**
 * If the app is showing the 6-digit code step, read the code out of the stub's
 * mailbox and complete it. A no-op when the device was recognized or
 * `TWO_FACTOR_ENABLED=false`.
 */
async function completeTwoFactor(page: Page, email: string, sentAfter: number): Promise<void> {
  const codeInput = page.getByLabel('6-digit code');
  // Bounded, because a REJECTED sign-in (the wrong-password spec) correctly
  // stays on /login and shows no code step — there is nothing to race against
  // that is true in every branch, so this one waits and moves on.
  await codeInput.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
  if (!(await codeInput.isVisible().catch(() => false))) return;
  await codeInput.fill(await fetchAuthEmailCode(email, sentAfter, /sign-in code/i));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
}

// ─── Login helper ───────────────────────────────────────────────────────────
// ⚠️ SELECT ON WHAT THE ELEMENTS *ARE*, NEVER ON WHAT THEY *SAY*.
//
// This helper silently broke every login-dependent spec in the suite, and it
// did so TWICE over, in two independent ways that were stacked so that fixing
// the first only revealed the second:
//
//   1. It typed into `getByPlaceholder('you@domain.com')` with an
//      `.or(getByPlaceholder('Email address'))` fallback. The redesigned login
//      page renders `you@example.com`, and NEITHER alternative existed on the
//      page any more — the `.or` resolved to zero elements. Every caller died
//      on the first fill.
//   2. Behind that, `getByRole('button', { name: /Enter dashboard|Sign In/i })`
//      was a strict-mode violation waiting to happen: the page also has a
//      "Sign in with Google" button, which that case-insensitive regex matches
//      too. Two elements, hard failure — broken independently of (1), and
//      invisible for as long as (1) failed first.
//
// Both are the same root cause: the selectors keyed on COPY. Placeholder text
// and button labels are presentation, they get rewritten every redesign, and
// a test must not care. `type="email"`, `type="password"` and `type="submit"`
// are what these controls *are* — they are HTML semantics, not wording, and a
// login form cannot stop having them without ceasing to be a login form.
//
// `:visible` on the submit button matters: /login also renders a second
// `type="submit"` inside the 6-digit verification form, which is hidden in the
// credentials state.
//
// No `data-testid` is added for this. A testid would be one more thing to keep
// in sync, and it would assert less than the native semantics already do.

// ⚠️ THIS IS THE ONLY SIGN-IN IN THE SUITE, AND THAT IS ENFORCED.
// There were FOUR hand-rolled copies of this form (here, e2e/helpers/auth.ts,
// e2e/admin.spec.ts, e2e/admin-panel.spec.ts, plus four inline copies in
// e2e/brand/login.spec.ts). One redesign broke them one at a time, and nothing
// noticed, because a broken login reads as a navigation timeout in whatever
// spec happened to run next. `__tests__/e2e-single-login-helper.test.ts` now
// fails the unit suite if any spec navigates to a sign-in page itself, so the
// next copy is rejected instead of rotting.
export type LoginOptions = {
  /**
   * Which sign-in page to use. Brands sign in at `/login/brand`, creators at
   * `/login`; the app rejects the cross-role attempt on purpose, which is what
   * e2e/brand/login.spec.ts asserts.
   */
  at?: string;
  /** Clear cookies first — see the note inside. */
  clearCookies?: boolean;
  /**
   * Wait for this URL pattern instead of `landOn`. Brand sign-in may land on
   * the dashboard OR the onboarding flow, so there is no single path to wait
   * for.
   */
  expectURL?: RegExp;
};

export async function login(
  page: Page,
  email: string,
  password: string,
  /**
   * Where to land after a SUCCESSFUL sign-in, as an explicit `?callbackUrl=`
   * deep link, waited on before returning.
   *
   * It defaults to `/dashboard` because that is the path all twelve
   * successful-login callers already wait for with their own waitForURL —
   * and every one of those waits had quietly stopped being true.
   * The app's DEFAULT landing is no longer the dashboard: it is
   * `/posts/create` (`lib/account-home.ts#resolveLoginRedirect`, falling back
   * through `safeInternalPath(raw, "/posts/create")`). Rather than rewrite the
   * same stale assumption into twelve spec files, the helper now STATES where
   * it wants to be and gets there. `resolveLoginRedirect` honours an explicit
   * internal callbackUrl for ordinary creators, so this is the product's own
   * deep-link path, not a test-only hack.
   *
   * Pass `null` to submit and return immediately WITHOUT waiting — the
   * wrong-password test needs that, because a rejected sign-in correctly stays
   * on /login and any wait for a destination would simply time out.
   */
  landOn: string | null = '/dashboard',
  opts: LoginOptions = {},
): Promise<void> {
  const at = opts.at ?? '/login';
  // "Log in as X" has to mean "start as nobody, then become X". The `setup`
  // project seeds a signed-in CREATOR into every spec's storage state, and the
  // already-signed-in short circuit below would otherwise bounce a brand or
  // admin sign-in off the form before it rendered.
  if (opts.clearCookies) await page.context().clearCookies();

  // Already signed in? Then do NOT sign in again. Every call that reaches the
  // form spends one of the ten attempts `lib/auth/credentials.ts` allows per
  // email per 15 minutes, and the suite has 82 tests. With the `setup`
  // project's storage state loaded this returns on the first navigation and
  // costs nothing; with it cleared, the real sign-in below runs as normal.
  // Skipped when the caller cleared cookies (there is nothing to short
  // circuit) or named a non-default sign-in page (landing there signed in as
  // somebody else proves nothing).
  if (landOn && !opts.clearCookies && at === '/login') {
    await page.goto(landOn);
    if (!new URL(page.url()).pathname.startsWith('/login')) return;
  }
  await page.goto(
    landOn && at === '/login' ? `${at}?callbackUrl=${encodeURIComponent(landOn)}` : at,
  );
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  // Before the click: the mailbox is filtered on `at >= sentAfter`, so a code
  // from an EARLIER sign-in in the same spec must not satisfy this one. 1s of
  // slack absorbs the skew between this clock and the stub's ISO timestamp.
  const sentAfter = Date.now() - 1_000;
  await page.locator('button[type="submit"]:visible').click();
  await completeTwoFactor(page, email, sentAfter);
  // Block until the app has actually arrived. Without this the helper returned
  // mid-submit and every caller raced its own first assertion.
  if (opts.expectURL) await page.waitForURL(opts.expectURL, { timeout: 30_000 });
  else if (landOn) await page.waitForURL(`**${landOn}`, { timeout: 30_000 });
}

// ─── Register helper ────────────────────────────────────────────────────────
// Registration page at /register uses:
//   - Role selector buttons ("I'm a Creator" / "I'm a Brand")
//   - placeholder="Full Name" or "Company Name" depending on role
//   - placeholder="Email address"
//   - placeholder="Password"
//   - Button text "Continue"
// After submitting, it moves to a verification step.

export async function register(
  page: Page,
  email: string,
  password: string,
  name: string,
  callbackUrl?: '/become-editor',
): Promise<void> {
  await page.goto(callbackUrl ? `/register?callbackUrl=${encodeURIComponent(callbackUrl)}` : '/register');
  // Default role is CREATOR — "I'm a Creator" is pre-selected.
  //
  // ⛳ BOUND TO LABELS, NOT PLACEHOLDERS (2026-09-06). These three were
  // `getByPlaceholder('Full Name' / 'Email address' / 'Password')`, and the
  // register form's placeholders were redesigned to 'Your name',
  // 'you@example.com' and '••••••••'. The LABELS are unchanged
  // (app/register/page.tsx:423, 433, 444) and are the accessible name a real
  // user navigates by, so they are both more stable and a better assertion —
  // a field that loses its label is a defect, whereas a field that changes
  // placeholder copy is not.
  //
  // This was invisible until today: a describe-scope `test.skip` in
  // e2e/auth.spec.ts was darkening the whole authentication suite, so these
  // two registration tests had never run locally and the drift went unseen.
  await page.getByLabel('Full Name').fill(name);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

// ─── Toast helper ───────────────────────────────────────────────────────────
// The toast system renders in a fixed container at top-right with role-based
// divs. Toast text appears in a <p> inside the toast component.

export async function waitForToast(page: Page, text?: string): Promise<void> {
  if (text) {
    await expect(page.locator('text=' + text).first()).toBeVisible({ timeout: 10_000 });
  } else {
    // Wait for any toast to appear (fixed top-4 right-4 container)
    await expect(
      page.locator('.fixed.top-4.right-4 >> visible=true').first(),
    ).toBeVisible({ timeout: 10_000 });
  }
}

// ─── Navigate helper ────────────────────────────────────────────────────────
// waitUntil: 'domcontentloaded', NEVER 'networkidle'. Playwright's default
// test timeout is 30s, and the FIRST navigation after a nuked `.next` spends
// that budget in Next's compile before the network ever goes idle — observed
// as `page.goto: Test timeout of 30000ms exceeded ... waiting until
// "networkidle"` on whichever spec happens to touch a heavy route first
// (e2e/finances.spec.ts:23 while gating PR #1494). Readiness is the caller's
// existing `expect(...).toBeVisible({ timeout })`. Callers that intercept a
// request already wait themselves (several `waitForLoadState('networkidle')`
// after this helper). `__tests__/e2e-navigateTo-waituntil.guard.test.ts`
// fails the unit suite if this drifts back.

export async function navigateTo(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
}

// ─── Wait for app to load (spinner gone) ────────────────────────────────────

export async function waitForPageReady(page: Page): Promise<void> {
  // Wait for the main loading spinner to disappear
  await page.waitForLoadState('networkidle');
}

// ─── Planner slideout ───────────────────────────────────────────────────────
/**
 * Open the post slideout from the Auto Poster's Planner tab.
 *
 * WHY THIS IS SHARED: the post form is no longer a page. The standalone manual
 * upload form under /posts/create — "Manual Upload", "Video Asset", "Schedule
 * Time", "Batch Upload from Drive Folder" — is gone; none of those strings
 * exist in app/ or components/ any more. Everything it did now happens in
 * `components/posts/PlannerSlideout`, reached by clicking a planner row.
 * e2e/posts.spec.ts and e2e/post-planner.spec.ts both need that, and neither
 * should own it.
 *
 * Returns `false` when the planner has no rows, so a caller can skip HONESTLY.
 * The gate this replaces looked for a '7-day planner' legend that no longer
 * renders, so it was always false — those tests had been silently skipping
 * rather than passing, which is the worst of both.
 */
export async function openPlannerSlideout(page: Page): Promise<boolean> {
  await navigateTo(page, '/posts/create?tab=planner');
  await page.waitForLoadState('networkidle');

  const planner = page.locator('[data-tutorial="post-planner"]');
  await expect(planner).toBeVisible({ timeout: 15_000 });

  // `data-testid="planner-row"` (components/posts/PostPlannerTable.tsx:3097),
  // NOT the row's title text: an unfilled row reads "New video" but a real one
  // carries the creator's own title, so keying on the words would work only on
  // an empty planner.
  const row = planner.getByTestId('planner-row').first();
  if ((await row.count()) === 0) return false;
  if (!(await row.isVisible().catch(() => false))) return false;

  await row.click();
  // The caption field is the slideout's own — the planner behind it has none.
  await expect(page.getByPlaceholder('Write an engaging caption...')).toBeVisible({
    timeout: 10_000,
  });
  return true;
}
