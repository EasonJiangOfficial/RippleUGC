"use client";

/**
 * THE EDITOR APPLICATION FORM — owner, 2026-08-15, verbatim: *"for the
 * application there should be questions right now I just click the button and it
 * just sends it, it also doesnt collect my email or anything"*.
 *
 * ═══ EVERY FIELD HAS TO EARN AN APPROVE/REJECT DECISION ════════════════════
 * The owner reads every one of these BY HAND. So the test for keeping a
 * question is not "would it be nice to know" — it is "would the answer change
 * the decision". Nine questions, six required, and the three optional ones are
 * marked as optional so nobody stalls on them.
 *
 * ⚠️ THERE IS NO EMAIL FIELD, AND THAT IS THE ANSWER TO "it doesnt collect my
 * email". Applying requires a session, so Ripple already holds the address —
 * showing it, and saying plainly that it is where the answer comes, is strictly
 * better than a second box that can disagree with the account. The strip at the
 * top of the form is that.
 *
 * ⛔ NO PAYPAL, NO TAX DETAILS. Collected at `/editor/onboarding` AFTER
 * approval. Asking a stranger for payment details before anyone has agreed to
 * work with them is a trust smell, and it would store real financial data for
 * every application that gets declined.
 *
 * ═══ THE CLIENT VALIDATES FOR COMFORT. THE SERVER DECIDES. ═════════════════
 * Everything below is re-checked in `app/api/become-editor/route.ts` against
 * `editorApplicationSchema`, which is `.strict()`. Nothing here is a security
 * boundary — a `<select>` is a suggestion to a browser, not a constraint on a
 * request.
 */
import { useEffect, useState } from "react";
import { ChevronDown, Link2, Mail, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { AuthError } from "@/components/auth/AuthShell";
import {
  EDITOR_SOFTWARE_OPTIONS,
  EDITOR_TURNAROUND_OPTIONS,
  EDITOR_WEEKLY_CAPACITY_OPTIONS,
  EDITOR_YEARS_OPTIONS,
  isHttpUrl,
  type EditorApplicationAnswers,
  type EditorSoftware,
} from "@/lib/editor/application";
// Pure module (no imports at all) — safe in a client bundle, unlike
// lib/editor/capacity.ts which pulls in Prisma.
import { EDIT_REQUEST_DELIVERY_WINDOW_HOURS } from "@/lib/editor/windows";
import { COUNTRY_LIST, type CountryCode } from "@/lib/i18n/locales";

type Errors = Partial<Record<keyof EditorApplicationAnswers, string>>;

const MAX_LINKS = 5;

/**
 * A question block: the mono index, the label, the optional tag, the help line.
 * V2.1 is a technical drawing — nine questions in one column need a rule and a
 * number, or the reader loses their place halfway down.
 */
function Question({
  index,
  label,
  htmlFor,
  optional,
  help,
  error,
  children,
}: {
  index: string;
  label: string;
  htmlFor?: string;
  optional?: boolean;
  help?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-[var(--hairline)] pt-4 first:border-t-0 first:pt-0">
      <div className="mb-1.5 flex items-baseline gap-2.5">
        <span aria-hidden className="font-mono text-micro text-themed-dim">
          {index}
        </span>
        <label
          htmlFor={htmlFor}
          className="flex-1 text-start text-sm font-medium text-themed"
        >
          {label}
        </label>
        {optional ? (
          <span className="font-mono text-micro uppercase text-themed-dim">
            Optional
          </span>
        ) : null}
      </div>
      {help ? (
        <p className="mb-2 text-xs leading-relaxed text-themed-muted">{help}</p>
      ) : null}
      {children}
      {error ? (
        <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Native `<select>` on the shared input edge, with our own chevron. */
function Select({
  id,
  value,
  onChange,
  invalid,
  children,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  invalid?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "glass-input h-11 w-full appearance-none px-3 pe-9 text-sm",
          invalid &&
            "border-[color-mix(in_srgb,var(--color-danger)_60%,transparent)]",
        )}
      >
        {children}
      </select>
      <ChevronDown
        size={16}
        aria-hidden
        className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-themed-muted"
      />
    </div>
  );
}

export function EditorApplicationForm({
  accountEmail,
  maxActiveClaims,
  initialAnswers = null,
  working = false,
  error = "",
  onSubmit,
}: {
  /** From the session's `User.email`. Shown, never edited. */
  accountEmail: string | null;
  /** `EDITOR_MAX_ACTIVE_CLAIMS`, handed down by GET /api/become-editor. */
  maxActiveClaims: number;
  /** Answers already on file — a pending applicant is EDITING, not retyping. */
  initialAnswers?: EditorApplicationAnswers | null;
  working?: boolean;
  /** A server-side refusal. Rendered above the first question. */
  error?: string;
  onSubmit: (answers: EditorApplicationAnswers) => void;
}) {
  const [links, setLinks] = useState<string[]>(
    initialAnswers?.portfolioUrls?.length ? [...initialAnswers.portfolioUrls] : [""],
  );
  const [years, setYears] = useState<string>(initialAnswers?.yearsEditing ?? "");
  const [software, setSoftware] = useState<EditorSoftware[]>(
    (initialAnswers?.software as EditorSoftware[]) ?? [],
  );
  const [softwareOther, setSoftwareOther] = useState(
    initialAnswers?.softwareOther ?? "",
  );
  const [capacity, setCapacity] = useState<string>(
    initialAnswers?.weeklyVideoCapacity ? String(initialAnswers.weeklyVideoCapacity) : "",
  );
  const [turnaround, setTurnaround] = useState<string>(initialAnswers?.turnaround ?? "");
  const [discord, setDiscord] = useState(initialAnswers?.discordHandle ?? "");
  const [niches, setNiches] = useState(initialAnswers?.niches ?? "");
  const [timezone, setTimezone] = useState(initialAnswers?.timezone ?? "");
  const [notes, setNotes] = useState(initialAnswers?.notes ?? "");
  /**
   * WHERE THEY ARE FROM. Owner, 2026-08-27: *"when theyre creating their eidtor
   * account they should choose where theyre from"*. It is the seed for the
   * editor's UI language (lib/i18n COUNTRY to LOCALE map), which is why it is
   * asked here, once, and never again.
   */
  const [country, setCountry] = useState<string>(initialAnswers?.country ?? "");
  const [errors, setErrors] = useState<Errors>({});

  // The browser already knows. Filled after mount, never during render — the
  // server has no timezone to agree with, and a mismatch is a hydration error.
  useEffect(() => {
    if (timezone) return;
    try {
      setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
    } catch {
      /* a browser with no ICU data just leaves it blank */
    }
    // Runs once; `timezone` is read only to avoid stomping a restored answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleSoftware(value: EditorSoftware) {
    setSoftware((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (working) return;

    const cleanedLinks = links.map((l) => l.trim()).filter(Boolean);
    const next: Errors = {};

    if (cleanedLinks.length === 0) {
      next.portfolioUrls = "Add at least one link to your work.";
    } else if (!cleanedLinks.every(isHttpUrl)) {
      next.portfolioUrls = "Links must start with http:// or https://";
    }
    if (!country) next.country = "Pick where you are based.";
    if (!years) next.yearsEditing = "Pick one.";
    if (software.length === 0) next.software = "Pick at least one.";
    if (software.includes("OTHER") && !softwareOther.trim()) {
      next.softwareOther = "Tell us which software.";
    }
    if (!capacity) next.weeklyVideoCapacity = "Pick one.";
    if (!turnaround) next.turnaround = "Pick one.";
    if (discord.trim().length < 2) next.discordHandle = "We need your Discord handle.";

    setErrors(next);
    if (Object.keys(next).length > 0) return;

    onSubmit({
      country: country as CountryCode,
      portfolioUrls: cleanedLinks,
      yearsEditing: years as EditorApplicationAnswers["yearsEditing"],
      software,
      // Omitted rather than sent empty: the schema refuses free text when
      // "Other" is not ticked, and `""` is not the same as "not answered".
      ...(software.includes("OTHER") ? { softwareOther: softwareOther.trim() } : {}),
      weeklyVideoCapacity: Number(capacity),
      turnaround: turnaround as EditorApplicationAnswers["turnaround"],
      discordHandle: discord.trim(),
      ...(niches.trim() ? { niches: niches.trim() } : {}),
      ...(timezone.trim() ? { timezone: timezone.trim() } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      {error ? <AuthError testId="become-editor-error">{error}</AuthError> : null}

      {/* ⚠️ NOT AN INPUT. The account address, stated, so "you didn't collect my
          email" is answered without a second source of truth for it. */}
      <div
        data-testid="become-editor-account-email"
        className="flex items-start gap-2.5 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3"
      >
        <Mail size={15} aria-hidden className="mt-0.5 shrink-0 text-themed-muted" />
        <p className="text-xs leading-relaxed text-themed-muted">
          We reply to{" "}
          <span className="break-all font-mono text-themed">
            {accountEmail ?? "your Ripple account email"}
          </span>
          . That is your Ripple account address. Change it in Settings, not
          here.
        </p>
      </div>

      <Question
        index="01"
        label="Where are you based?"
        htmlFor="ea-country"
        error={errors.country}
        help="This sets the language your editor workspace opens in. You can change the language any time in Settings."
      >
        <Select
          id="ea-country"
          value={country}
          onChange={setCountry}
          invalid={Boolean(errors.country)}
        >
          <option value="">Select a country</option>
          {COUNTRY_LIST.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </Select>
      </Question>

      <Question
        index="02"
        label="Portfolio or reel links"
        error={errors.portfolioUrls}
        help={
          <>
            The one that decides it. A reel, a Drive folder, a channel: anywhere
            finished work of yours can be watched. Up to {MAX_LINKS}.
          </>
        }
      >
        <div className="space-y-2">
          {links.map((link, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Link2
                  size={15}
                  aria-hidden
                  className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-themed-muted"
                />
                <input
                  type="url"
                  inputMode="url"
                  // ⚠️ THE VALUE IS A URL, SO IT IS LTR IN EVERY LANGUAGE.
                  // Without this the field inherits `dir="rtl"` from the page
                  // and the bidi algorithm reorders the neutrals: the
                  // placeholder `https://…` renders as `…//:https`, and a
                  // pasted link reads back scrambled. Verified in a live
                  // browser at 900px, Urdu locale. Same reasoning as the two
                  // email fields (EditorPayoutDestinationCard, EditorManager).
                  dir="ltr"
                  aria-label={`Portfolio link ${i + 1}`}
                  placeholder="https://…"
                  value={link}
                  maxLength={500}
                  onChange={(e) =>
                    setLinks((prev) =>
                      prev.map((v, j) => (j === i ? e.target.value : v)),
                    )
                  }
                  className={cn(
                    "glass-input h-11 w-full ps-9 pe-3 text-sm",
                    errors.portfolioUrls &&
                      "border-[color-mix(in_srgb,var(--color-danger)_60%,transparent)]",
                  )}
                />
              </div>
              {links.length > 1 && (
                <button
                  type="button"
                  aria-label={`Remove link ${i + 1}`}
                  onClick={() => setLinks((prev) => prev.filter((_, j) => j !== i))}
                  className="flex h-11 w-9 shrink-0 items-center justify-center border border-[var(--border-strong)] text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                >
                  <X size={15} aria-hidden />
                </button>
              )}
            </div>
          ))}
          {links.length < MAX_LINKS && (
            <button
              type="button"
              onClick={() => setLinks((prev) => [...prev, ""])}
              // ⚠️ NOT uppercase. `__tests__/design/typography-hierarchy.test.ts`
              // refuses caps on an interactive control: caps read as a label,
              // and a label that turns out to be a button is a control people
              // do not find. The mono/micro pairing stays; the caps do not.
              className="inline-flex items-center gap-1.5 font-mono text-micro text-themed-muted transition-colors hover:text-themed"
            >
              <Plus size={13} aria-hidden />
              Add another link
            </button>
          )}
        </div>
      </Question>

      <Question
        index="03"
        label="Years editing short-form video"
        htmlFor="ea-years"
        error={errors.yearsEditing}
      >
        <Select id="ea-years" value={years} onChange={setYears} invalid={!!errors.yearsEditing}>
          <option value="">Choose…</option>
          {EDITOR_YEARS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Question>

      <Question index="04" label="Primary software" error={errors.software}>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {EDITOR_SOFTWARE_OPTIONS.map((o) => {
            const checked = software.includes(o.value);
            return (
              <label
                key={o.value}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 border px-3 py-2.5 text-sm transition-colors",
                  checked
                    ? "border-[var(--link)] bg-[color-mix(in_srgb,var(--link)_8%,transparent)] text-themed"
                    : "border-[var(--border-strong)] text-themed-muted hover:bg-[var(--surface-hover)]",
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSoftware(o.value)}
                  className="h-4 w-4 shrink-0 accent-[var(--link)]"
                />
                {o.label}
              </label>
            );
          })}
        </div>
        {software.includes("OTHER") && (
          <input
            type="text"
            aria-label="Which other software"
            placeholder="Which one?"
            value={softwareOther}
            maxLength={60}
            onChange={(e) => setSoftwareOther(e.target.value)}
            className={cn(
              "glass-input mt-2 h-11 w-full px-3 text-sm",
              errors.softwareOther &&
                "border-[color-mix(in_srgb,var(--color-danger)_60%,transparent)]",
            )}
          />
        )}
        {errors.softwareOther ? (
          <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-danger)]">
            {errors.softwareOther}
          </p>
        ) : null}
      </Question>

      <Question
        index="05"
        label="Videos you can turn around per week"
        htmlFor="ea-capacity"
        error={errors.weeklyVideoCapacity}
        help={
          <>
            Be realistic: this is what we match jobs against. Separately, Ripple
            lets you hold <strong>{maxActiveClaims}</strong> jobs at a time, so a
            bigger number here means faster turnaround, not a longer queue.
          </>
        }
      >
        <Select
          id="ea-capacity"
          value={capacity}
          onChange={setCapacity}
          invalid={!!errors.weeklyVideoCapacity}
        >
          <option value="">Choose…</option>
          {EDITOR_WEEKLY_CAPACITY_OPTIONS.map((n) => (
            <option key={n} value={String(n)}>
              {n} per week
            </option>
          ))}
        </Select>
      </Question>

      <Question
        index="06"
        label="Typical turnaround on one video"
        htmlFor="ea-turnaround"
        error={errors.turnaround}
        help={
          <>
            From taking the job to delivering it. Ripple&apos;s own deadline is{" "}
            {EDIT_REQUEST_DELIVERY_WINDOW_HOURS} hours. Answer honestly, we would
            rather know now.
          </>
        }
      >
        <Select
          id="ea-turnaround"
          value={turnaround}
          onChange={setTurnaround}
          invalid={!!errors.turnaround}
        >
          <option value="">Choose…</option>
          {EDITOR_TURNAROUND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Question>

      <Question
        index="07"
        label="Discord handle"
        htmlFor="ea-discord"
        error={errors.discordHandle}
        help="Ripple's editors work out of Discord. You have to link your Discord account after approval anyway, so this is how we find you in the server."
      >
        <input
          id="ea-discord"
          type="text"
          placeholder="yourhandle"
          value={discord}
          maxLength={64}
          autoComplete="off"
          onChange={(e) => setDiscord(e.target.value)}
          className={cn(
            "glass-input h-11 w-full px-3 text-sm",
            errors.discordHandle &&
              "border-[color-mix(in_srgb,var(--color-danger)_60%,transparent)]",
          )}
        />
      </Question>

      <Question
        index="08"
        label="Strongest niches or styles"
        htmlFor="ea-niches"
        optional
        help="Fitness, finance, talking-head, gameplay, faceless: whatever you are fastest at."
      >
        <input
          id="ea-niches"
          type="text"
          placeholder="e.g. fitness, talking-head, meme edits"
          value={niches}
          maxLength={200}
          onChange={(e) => setNiches(e.target.value)}
          className="glass-input h-11 w-full px-3 text-sm"
        />
      </Question>

      <Question index="09" label="Timezone" htmlFor="ea-timezone" optional>
        <input
          id="ea-timezone"
          type="text"
          placeholder="Europe/London"
          value={timezone}
          maxLength={64}
          onChange={(e) => setTimezone(e.target.value)}
          className="glass-input h-11 w-full px-3 text-sm"
        />
      </Question>

      <Question
        index="10"
        label="Anything else we should know"
        htmlFor="ea-notes"
        optional
      >
        <textarea
          id="ea-notes"
          rows={4}
          placeholder="Optional. Keep it short."
          value={notes}
          maxLength={1000}
          onChange={(e) => setNotes(e.target.value)}
          className="glass-input w-full resize-y px-3 py-2.5 text-sm"
        />
        <p className="mt-1 text-end font-mono text-micro text-themed-dim">
          {notes.length}/1000
        </p>
      </Question>

      <div className="border-t border-[var(--hairline)] pt-4">
        <Button
          type="submit"
          variant="primary"
          className="h-11 w-full text-sm"
          isLoading={working}
        >
          {initialAnswers ? "Update my application" : "Send my application"}
        </Button>
        <p className="mt-2 text-center text-xs text-themed-muted">
          Every application is read by a person. Nothing here is public.
        </p>
      </div>
    </form>
  );
}
