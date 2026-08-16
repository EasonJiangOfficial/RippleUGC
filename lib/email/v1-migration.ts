/**
 * The V1 → V2 migration email: the same explanation as the in-app notice, for
 * the users who will not come back to the app until something tells them to.
 *
 * ⚠️ TWO COHORTS, TWO DECKS, TWO SURFACES. Every string is read from
 * `v1MigrationCopyFor(user)` (lib/plan/v1-migration-notice.ts), which the
 * in-app notice renders from too. Trial users get the loss-and-trial deck.
 * Paying legacy users get the reassurance deck. Same honesty, same order, same
 * numbers, by construction rather than by discipline.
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
  V1_MIGRATION_PLANS_HREF,
  formatV1MigrationPlanLine,
  v1MigrationCopyFor,
  type V1MigrationCopyDeck,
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
function optionalSection(
  title: string | undefined,
  lines: readonly string[] | undefined,
): string {
  if (!title || !lines || lines.length === 0) return "";
  return section(title, lines);
}

function renderV1MigrationEmailBody(copy: V1MigrationCopyDeck): string {
  const plansUrl = `${APP_URL}${V1_MIGRATION_PLANS_HREF}`;
  return emailShell(
    [
      emailEyebrow(),
      emailHeading(escapeHtml(copy.heading)),
      emailParagraph(escapeHtml(copy.intro)),
      // Optional sections stay absent (not blank) so a payer never sees
      // "What you lost" or a trial they were never granted.
      optionalSection(copy.lossesHeading, copy.losses),
      optionalSection(copy.changedHeading, copy.changed),
      section(copy.keepsHeading, copy.keeps),
      optionalSection(copy.trialHeading, copy.trial),
      section(copy.plansHeading, copy.plans.map(formatV1MigrationPlanLine)),
      emailParagraph(escapeHtml(copy.plansFootnote)),
      emailButton(plansUrl, escapeHtml(copy.seePlansLabel)),
      emailFootnote(
        "You are getting this because your Ripple account was moved to V2.",
      ),
    ].join(""),
  );
}

export function buildV1MigrationEmail(
  user: V1MigrationNoticeUser,
): V1MigrationEmail | null {
  const copy = v1MigrationCopyFor(user);
  if (!copy) return null;

  return { subject: copy.subject, html: renderV1MigrationEmailBody(copy) };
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
