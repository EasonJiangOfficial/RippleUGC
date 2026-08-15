/**
 * The V1 → V2 migration email: the same explanation as the in-app notice, for
 * the users who will not come back to the app until something tells them to.
 *
 * ⚠️ ONE COPY DECK, TWO SURFACES. Every string is read from `V1_MIGRATION_COPY`
 * (lib/plan/v1-migration-notice.ts), which the in-app notice renders from too.
 * Same honesty, same order, same numbers, by construction rather than by
 * discipline. `__tests__/v1-migration-comms.test.ts` asserts the losses appear
 * in the RENDERED HTML of this email, so softening it fails the suite.
 *
 * ⚠️ NO SECOND MAILER. Built with the shared `lib/email/brand.ts` helpers and
 * queued through `enqueueEmail` (lib/email/outbox.ts) like every other template
 * here. The worker's outbox drain is what actually talks to a provider, so
 * nothing in this module can send on its own.
 *
 * Copy rule (owner mandate): NO em dashes or en dashes.
 */
import {
  emailButton,
  emailEyebrow,
  emailFootnote,
  emailHeading,
  emailParagraph,
  emailShell,
  EMAIL_BRAND,
} from "./brand";
import { escapeHtml } from "./video-card";
import { enqueueEmail, type EnqueueEmailResult } from "./outbox";
import {
  V1_MIGRATION_COPY,
  V1_MIGRATION_PLANS_HREF,
  formatV1MigrationPlanLine,
  isMigratedFromV1,
  type V1MigrationNoticeUser,
} from "@/lib/plan/v1-migration-notice";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

/** A titled block of lines, matching the notice's section order. */
function section(title: string, lines: readonly string[]): string {
  const items = lines
    .map(
      (line) =>
        `<li style="color:${EMAIL_BRAND.body};margin:0 0 8px;line-height:1.55;font-size:15px;">${escapeHtml(line)}</li>`,
    )
    .join("");
  return `<p style="margin:24px 0 6px;color:${EMAIL_BRAND.ink};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">${escapeHtml(title)}</p><ul style="margin:0;padding-left:20px;">${items}</ul>`;
}

export interface V1MigrationEmailUser extends V1MigrationNoticeUser {
  id: string;
  email: string;
}

export interface V1MigrationEmail {
  subject: string;
  html: string;
}

/**
 * Render the email, or return NULL for anyone who is not a migrated legacy user.
 *
 * The cohort gate lives HERE rather than only at the call site, so a future
 * caller that forgets to filter cannot mail an apology to a native V2 signup for
 * a change that never happened to them. Same predicate as the in-app notice.
 *
 * ⚠️ `v1NoticeDismissedAt` is deliberately NOT read. Dismissing the in-app
 * banner means "I have read this on screen", not "do not email me". The email is
 * a one-shot announcement deduped by `messageKey`, not a recurring nag, so the
 * dismissal has nothing to suppress.
 */
export function buildV1MigrationEmail(
  user: V1MigrationNoticeUser,
): V1MigrationEmail | null {
  if (!isMigratedFromV1(user)) return null;

  const plansUrl = `${APP_URL}${V1_MIGRATION_PLANS_HREF}`;

  const html = emailShell(
    [
      emailEyebrow(),
      emailHeading(escapeHtml(V1_MIGRATION_COPY.heading)),
      emailParagraph(escapeHtml(V1_MIGRATION_COPY.intro)),
      // Losses FIRST, exactly as on screen. The order is the honesty.
      section(V1_MIGRATION_COPY.lossesHeading, V1_MIGRATION_COPY.losses),
      section(V1_MIGRATION_COPY.keepsHeading, V1_MIGRATION_COPY.keeps),
      section(V1_MIGRATION_COPY.trialHeading, V1_MIGRATION_COPY.trial),
      section(
        V1_MIGRATION_COPY.plansHeading,
        V1_MIGRATION_COPY.plans.map(formatV1MigrationPlanLine),
      ),
      emailParagraph(escapeHtml(V1_MIGRATION_COPY.plansFootnote)),
      emailButton(plansUrl, escapeHtml(V1_MIGRATION_COPY.seePlansLabel)),
      emailFootnote(
        "You are getting this because your Ripple account was moved to V2.",
      ),
    ].join(""),
  );

  return { subject: V1_MIGRATION_COPY.subject, html };
}

/**
 * ONE announcement per migrated account, ever. The `messageKey` carries no date
 * or attempt counter on purpose: re-running the sweep re-enqueues the same key,
 * `enqueueEmail` returns `deduped: true`, and nobody is apologised to twice.
 *
 * Returns null WITHOUT touching the outbox for a non-migrated user, so a bad
 * candidate query cannot become a send.
 */
export async function enqueueV1MigrationEmail(
  user: V1MigrationEmailUser,
): Promise<EnqueueEmailResult | null> {
  const built = buildV1MigrationEmail(user);
  if (!built) return null;

  return enqueueEmail({
    messageKey: `v1-migration:${user.id}`,
    to: user.email,
    subject: built.subject,
    html: built.html,
    costOwnerUserId: user.id,
  });
}
