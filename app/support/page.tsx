/**
 * `/support` — the FAQs, and one obvious way into Discord.
 *
 * Owner, 2026-08-15, verbatim: *"in the menu that pops up if someone clicks the
 * name in the nav bar should be a support page with faqs on what to do, most
 * communication will happen in the discord private chat of the user for
 * support"*.
 *
 * ═══ THIS IS NOT A TICKET SYSTEM, AND MUST NEVER LOOK LIKE ONE ═════════════
 * Support happens in the creator's own private Discord channel, provisioned by
 * the sweep in `lib/discord/provisioning.ts`. So there is no "we'll get back to
 * you", no email address, and no queue. Three jobs, IN THIS ORDER:
 *   1. put the creator in the right Discord room in one click,
 *   2. answer the common things so the question is never asked, and
 *   3. take a bug report or a piece of feedback that needs no reply.
 * The routing for (1) lives in `lib/discord/support-link.ts`, which handles the
 * not-linked case as a first-class state rather than a dead end.
 *
 * ═══ WHY (3) IS LAST, AND WHY IT IS HERE AT ALL ════════════════════════════
 * Added 2026-08-16. `components/help/FeedbackForm.tsx` was mounted ONLY in the
 * floating "?" `HelpWidget`, which is being replaced by a full-screen agent —
 * so feedback and bug reporting were about to have no door anywhere in the
 * product. The owner moved that door here.
 *
 * It sits BELOW the FAQs on purpose. A form above them is the exact
 * anti-pattern this page was designed against: it invites the question the FAQ
 * already answers, and it outranks Discord, which is the real support path. So
 * the two intents stay separated by placement — someone who wants a HUMAN hits
 * the Discord card first, and someone reporting a BUG is pointed straight down
 * by the anchor in the header rather than having to hunt. The form itself is
 * imported, never copied: see `components/support/SupportFeedbackSection.tsx`.
 *
 * ═══ WHY A SERVER COMPONENT ════════════════════════════════════════════════
 * Resolving "your own private channel" needs `User.discordUserId` AND the
 * `DiscordMemberProvision` row that holds `supportChannelId`. Doing that here
 * costs one query and no new API route; a client component would have needed a
 * route, a fetch, a loading state and a failure state to render one link.
 *
 * ═══ WHY <details> AND NOT AN ACCORDION COMPONENT ══════════════════════════
 * Native disclosure: keyboard accessible, findable by the browser's own in-page
 * search, and zero JavaScript — so this page stays a server component end to
 * end. An FAQ's only job is to be scannable, and a list of questions with the
 * answers folded away is the most scannable shape there is.
 *
 * The route is NOT listed in `lib/route-classification.ts`, which is correct:
 * unlisted means auth-required and shell-full, so it wears the sidebar it is
 * reached from.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { ChevronDown, LifeBuoy } from "lucide-react";

import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { PageHeader } from "@/components/ui/PageHeader";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { buildSupportFaqs } from "@/lib/support/faqs";
import { SupportFeedbackSection } from "@/components/support/SupportFeedbackSection";
import {
  resolveSupportDestination,
  type SupportAction,
  type SupportDiscordState,
} from "@/lib/discord/support-link";
import { discordEditorInviteUrl } from "@/lib/discord/community-config";
import { userHoldsEditorSeat } from "@/lib/editor/auth";

// Reads the signed-in creator's support context from Postgres per request
// (`@/lib/prisma` directly); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Support",
  description: "Answers to the common questions, and a way into your private Discord channel.",
};

const NOT_LINKED: SupportDiscordState = {
  linked: false,
  guildId: null,
  supportChannelId: null,
};

const SIGNED_OUT: SupportDiscordState = { ...NOT_LINKED, signedIn: false };

/**
 * What we know about this viewer's Discord.
 *
 * ⚠️ THE CHANNEL LOOKUP IS DELIBERATELY ITS OWN GUARDED QUERY, NOT A RELATION
 * SELECT ON THE USER (2026-08-15). `DiscordMemberProvision` is in
 * `schema.prisma` but the table does NOT exist in the live database yet —
 * verified directly: Prisma answers `P2021 The table
 * public.DiscordMemberProvision does not exist in the current database`. Joined
 * into the user select, that error takes the WHOLE page down with a 500. This
 * is the support page: it is the page people open when something is already
 * broken, so it degrades to the server invite instead of failing. The same
 * catch covers the (equally real) case of a deployment that has the table but
 * has never configured the guild, so the sweep has never run.
 */
async function loadDiscordState(): Promise<SupportDiscordState> {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id ?? null;
  if (userId === null) return SIGNED_OUT;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { discordUserId: true },
  });
  if (user === null || user.discordUserId === null) return NOT_LINKED;

  try {
    const provision = await prisma.discordMemberProvision.findFirst({
      where: { userId, supportChannelId: { not: null } },
      select: { guildId: true, supportChannelId: true },
      orderBy: { provisionedAt: "desc" },
    });
    return {
      linked: true,
      guildId: provision?.guildId ?? null,
      supportChannelId: provision?.supportChannelId ?? null,
    };
  } catch {
    // Linked, but we cannot resolve their room — `resolveSupportDestination`
    // sends them to the server, which is the honest answer.
    return { linked: true, guildId: null, supportChannelId: null };
  }
}

/**
 * WHICH INVITE THIS VIEWER GETS — resolved by AUDIENCE, not by page.
 *
 * `/support` is one page reached by creators and editors alike, and the two
 * Discord invites grant DIFFERENT ROLES on join (community → UGC Creator,
 * editor → Editor). `resolveSupportDestination` is pure and takes no session,
 * so the choice is made here and handed to it.
 *
 * `userHoldsEditorSeat` is the same predicate `requireEditor` uses — a
 * `BrandTeamMember` with an editor role, NOT a global account role — so this
 * can never disagree with the gate. Editors keep their invite. Everyone else
 * (creators, signed-out visitors) gets `null`: the Connect Discord flow, not a
 * public invite. A failed seat lookup reads as "no seat", so it also lands on the creator path.
 */
async function loadInviteUrl(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id ?? null;
  // Creators and signed-out visitors get NO public invite (null): they go
  // through Connect Discord, which links the account and joins the guild.
  if (userId === null) return null;
  return (await userHoldsEditorSeat(userId)) ? discordEditorInviteUrl() : null;
}

const PRIMARY_ACTION_CLASS =
  "glass-button-primary inline-flex h-9 items-center justify-center gap-2 px-4 text-control font-semibold";
const SECONDARY_ACTION_CLASS =
  "inline-flex h-9 items-center justify-center gap-2 border border-[var(--border-strong)] px-4 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]";

function ActionLink({
  action,
  className,
}: {
  action: SupportAction;
  className: string;
}) {
  // A link OUT of the app (Discord, or the OAuth start route, which answers
  // with a 302 to discord.com) must be a plain anchor: next/link would try to
  // client-navigate it.
  return (
    <a
      href={action.href}
      target={action.external ? "_blank" : undefined}
      rel={action.external ? "noopener noreferrer" : undefined}
      data-testid={`support-discord-${action.kind}`}
      className={className}
    >
      <DiscordIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {action.label}
    </a>
  );
}

export default async function SupportPage() {
  const [state, inviteUrl] = await Promise.all([
    loadDiscordState(),
    loadInviteUrl(),
  ]);
  const destination = resolveSupportDestination(state, inviteUrl);
  const sections = buildSupportFaqs();

  return (
    <div className="max-w-3xl space-y-12 pb-16">
      {/* No `icon` prop: PageHeader is a client component, and a server
          component cannot hand it a component TYPE ("Functions cannot be
          passed directly to Client Components"). An ELEMENT crosses the
          boundary fine, so the mark rides inside `title`. */}
      <PageHeader
        title={
          <span className="flex items-center gap-2.5">
            <LifeBuoy
              className="h-7 w-7 shrink-0 text-[var(--color-primary)]"
              aria-hidden="true"
            />
            Support
          </span>
        }
        description={
          <>
            Most answers are below. For anything else, message us in your private Discord
            channel. That is where we answer. Found a bug?{" "}
            <a
              href="#report"
              data-testid="support-report-jump"
              className="font-medium text-[var(--link)] hover:underline"
            >
              Report it here
            </a>
            .
          </>
        }
      />

      {/* ═══ THE PRIMARY ACTION ═══════════════════════════════════════════
          The V2.1 footer-card idiom from JoinDiscordCard: hairline frame, flat
          surface, Discord's brand colour spent only on the 2px inset accent
          edge and the mark. Brand colours are frozen by policy (the same rule
          that keeps YouTube red out of --color-danger), so #5865F2 stays a
          literal here and nowhere else. */}
      <section
        data-testid="support-discord-card"
        aria-labelledby="support-discord-heading"
        className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-6 shadow-[inset_2px_0_0_#5865F2]"
      >
        <div className="flex items-center gap-2.5">
          <DiscordIcon className="h-5 w-5 shrink-0 text-[#5865F2]" aria-hidden="true" />
          <h2 id="support-discord-heading" className="text-heading-3 text-themed">
            Talk to us on Discord
          </h2>
        </div>
        <p className="mt-2 max-w-xl text-body text-themed-muted">{destination.explainer}</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <ActionLink action={destination.primary} className={PRIMARY_ACTION_CLASS} />
          {destination.secondary && (
            <ActionLink action={destination.secondary} className={SECONDARY_ACTION_CLASS} />
          )}
        </div>
      </section>

      {sections.map((section) => (
        <section key={section.id} aria-labelledby={`support-section-${section.id}`}>
          <h2
            id={`support-section-${section.id}`}
            className="text-micro uppercase text-themed-dim"
          >
            {section.title}
          </h2>
          <div className="mt-3 border-t border-[var(--hairline)]">
            {section.items.map((faq) => (
              <details
                key={faq.id}
                id={faq.id}
                data-testid={`support-faq-${faq.id}`}
                className="group border-b border-[var(--hairline)]"
              >
                <summary className="flex cursor-pointer list-none items-start justify-between gap-4 py-4 text-body font-medium text-themed transition-colors duration-state ease-state hover:text-[var(--link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--link)] [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0">{faq.question}</span>
                  <ChevronDown
                    className="mt-0.5 h-4 w-4 shrink-0 text-themed-dim transition-transform duration-state ease-state group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <div className="space-y-3 pb-5 pr-8">
                  {faq.answer.map((paragraph, i) => (
                    <p key={i} className="text-body text-themed-muted">
                      {paragraph}
                    </p>
                  ))}
                  {faq.link && (
                    <Link
                      href={faq.link.href}
                      className="inline-flex text-control font-medium text-[var(--link)] hover:underline"
                    >
                      {faq.link.label}&nbsp;&rarr;
                    </Link>
                  )}
                </div>
              </details>
            ))}
          </div>
        </section>
      ))}

      {/* Last, and deliberately so. See the docblock: a form above the FAQs
          invites the question the FAQ already answers, and outranks Discord.
          It replaces the old "Still stuck?" footer, which pointed at the same
          Discord destination this section's inline link does. */}
      <SupportFeedbackSection ask={destination.primary} />
    </div>
  );
}
