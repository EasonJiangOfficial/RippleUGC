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
import { Link2, Mail, Plus, X } from "lucide-react";
import { SelectField, type SelectFieldOption } from "@/components/ui/SelectField";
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
import { EDITOR_COUNTRY_KEYS } from "@/lib/editor/application";
import type { MessageKey } from "@/lib/i18n/catalogue";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

type ErrorKeys = Partial<Record<keyof EditorApplicationAnswers, MessageKey<"workspace">>>;

const MAX_LINKS = 5;

/**
 * A question block: the mono index, the label, the optional tag, the help line.
 * V2.1 is a technical drawing — nine questions in one column need a rule and a
 * number, or the reader loses their place halfway down.
 */
function Question({
  index,
  label,
  optionalLabel,
  htmlFor,
  optional,
  help,
  error,
  children,
}: {
  index: string;
  label: string;
  /** The translated "Optional" tag. Passed in: this is not the hook's place. */
  optionalLabel: string;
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
            {optionalLabel}
          </span>
        ) : null}
      </div>
      {help ? (
        <p className="mb-2 text-xs leading-relaxed text-themed-muted">{help}</p>
      ) : null}
      {children}
      {error ? (
        <p role="alert" className="mt-1.5 text-start text-xs font-medium text-[var(--color-danger)]">
          {/* bdi: English copy on an RTL page keeps its full stop on the right. */}
          <bdi>{error}</bdi>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The app's standard dropdown (owner 2026-10-29: "the ui need to match") at
 * this form's h-11 field scale. Its direction comes from the one Radix
 * DirectionProvider inside EditorDirection (lib/i18n/useEditorLocale.tsx).
 */
function Select({
  id,
  value,
  onChange,
  invalid,
  placeholder,
  options,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  invalid?: boolean;
  placeholder: string;
  options: SelectFieldOption[];
}) {
  return (
    <SelectField
      id={id}
      value={value}
      onValueChange={onChange}
      placeholder={placeholder}
      options={options}
      aria-invalid={invalid || undefined}
      className="h-11 text-sm"
    />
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
  // Message KEYS, translated at render: a string captured at submit time
  // stays in the language of that moment, so English errors sat on the Urdu
  // page after the locale changed (and in the harness, which submits on mount
  // before the stored locale loads).
  const [errorKeys, setErrors] = useState<ErrorKeys>({});
  const t = useEditorT("workspace");
  const errors = Object.fromEntries(
    Object.entries(errorKeys).map(([field, key]) => [field, t(key)]),
  ) as Partial<Record<keyof EditorApplicationAnswers, string>>;
  const optionalLabel = t("application.question.optional");
  // ⚠️ ASKED FOR WITHOUT VARS ON PURPOSE — see lib/i18n/en/workspace.ts. The
  // address is a styled <span>, so the sentence is split on its own token and
  // the element dropped into the seam, leaving the translator free to put the
  // address wherever their sentence needs it.
  const [emailBefore, emailAfter] = t("application.email.notice").split(
    "{email}",
  );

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
    const next: ErrorKeys = {};

    if (cleanedLinks.length === 0) {
      next.portfolioUrls = "application.error.portfolioRequired";
    } else if (!cleanedLinks.every(isHttpUrl)) {
      next.portfolioUrls = "application.error.portfolioScheme";
    }
    if (!country) next.country = "application.error.countryRequired";
    if (!years) next.yearsEditing = "application.error.pickOne";
    if (software.length === 0) next.software = "application.error.softwareRequired";
    if (software.includes("OTHER") && !softwareOther.trim()) {
      next.softwareOther = "application.error.softwareOther";
    }
    if (!capacity) next.weeklyVideoCapacity = "application.error.pickOne";
    if (!turnaround) next.turnaround = "application.error.pickOne";
    if (discord.trim().length < 2) {
      next.discordHandle = "application.error.discordRequired";
    }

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
          {emailBefore}
          <span className="break-all font-mono text-themed">
            {accountEmail ?? t("application.email.fallback")}
          </span>
          {emailAfter}
        </p>
      </div>

      <Question
        index="01"
        label={t("application.country.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-country"
        error={errors.country}
        help={t("application.country.help")}
      >
        <Select
          id="ea-country"
          value={country}
          onChange={setCountry}
          invalid={Boolean(errors.country)}
          placeholder={t("application.country.placeholder")}
          // ⚠️ `c.name` IS THE ADMIN'S ENGLISH, NOT THE APPLICANT'S. This is
          // the one list on the form where the reader is choosing THEMSELVES
          // out of five options, so "Pakistan" in Latin script inside an
          // otherwise-Urdu form is the string most likely to stop them.
          options={COUNTRY_LIST.map((c) => ({
            value: c.code,
            label: t(EDITOR_COUNTRY_KEYS[c.code]),
          }))}
        />
      </Question>

      <Question
        index="02"
        label={t("application.portfolio.label")}
        optionalLabel={optionalLabel}
        error={errors.portfolioUrls}
        help={t("application.portfolio.help", { max: MAX_LINKS })}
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
                  aria-label={t("application.portfolio.linkLabel", {
                    index: i + 1,
                  })}
                  placeholder={t("application.portfolio.linkPlaceholder")}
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
                  aria-label={t("application.portfolio.removeLink", {
                    index: i + 1,
                  })}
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
              {t("application.portfolio.addLink")}
            </button>
          )}
        </div>
      </Question>

      <Question
        index="03"
        label={t("application.years.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-years"
        error={errors.yearsEditing}
      >
        <Select
          id="ea-years"
          value={years}
          onChange={setYears}
          invalid={!!errors.yearsEditing}
          placeholder={t("application.selectPrompt")}
          options={EDITOR_YEARS_OPTIONS.map((o) => ({ value: o.value, label: t(o.key) }))}
        />
      </Question>

      <Question
        index="04"
        label={t("application.software.label")}
        optionalLabel={optionalLabel}
        error={errors.software}
      >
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
                {t(o.key)}
              </label>
            );
          })}
        </div>
        {software.includes("OTHER") && (
          <input
            type="text"
            aria-label={t("application.software.otherLabel")}
            placeholder={t("application.software.otherPlaceholder")}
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
          <p role="alert" className="mt-1.5 text-start text-xs font-medium text-[var(--color-danger)]">
            <bdi>{errors.softwareOther}</bdi>
          </p>
        ) : null}
      </Question>

      <Question
        index="05"
        label={t("application.capacity.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-capacity"
        error={errors.weeklyVideoCapacity}
        help={t("application.capacity.help", { max: maxActiveClaims })}
      >
        <Select
          id="ea-capacity"
          value={capacity}
          onChange={setCapacity}
          invalid={!!errors.weeklyVideoCapacity}
          placeholder={t("application.selectPrompt")}
          options={EDITOR_WEEKLY_CAPACITY_OPTIONS.map((n) => ({
            value: String(n),
            label: t("application.capacity.option", { count: n }),
          }))}
        />
      </Question>

      <Question
        index="06"
        label={t("application.turnaround.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-turnaround"
        error={errors.turnaround}
        help={t("application.turnaround.help", {
          hours: EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
        })}
      >
        <Select
          id="ea-turnaround"
          value={turnaround}
          onChange={setTurnaround}
          invalid={!!errors.turnaround}
          placeholder={t("application.selectPrompt")}
          options={EDITOR_TURNAROUND_OPTIONS.map((o) => ({ value: o.value, label: t(o.key) }))}
        />
      </Question>

      <Question
        index="07"
        label={t("application.discord.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-discord"
        error={errors.discordHandle}
        help={t("application.discord.help")}
      >
        <input
          id="ea-discord"
          type="text"
          placeholder={t("application.discord.placeholder")}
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
        label={t("application.niches.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-niches"
        optional
        help={t("application.niches.help")}
      >
        <input
          id="ea-niches"
          type="text"
          placeholder={t("application.niches.placeholder")}
          value={niches}
          maxLength={200}
          onChange={(e) => setNiches(e.target.value)}
          className="glass-input h-11 w-full px-3 text-sm"
        />
      </Question>

      <Question
        index="09"
        label={t("application.timezone.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-timezone"
        optional
      >
        <input
          id="ea-timezone"
          type="text"
          // i18n-exempt: an IANA timezone identifier, not prose. The same
          // literal string in every language; translating it makes it invalid.
          placeholder="Europe/London"
          value={timezone}
          maxLength={64}
          onChange={(e) => setTimezone(e.target.value)}
          className="glass-input h-11 w-full px-3 text-sm"
        />
      </Question>

      <Question
        index="10"
        label={t("application.notes.label")}
        optionalLabel={optionalLabel}
        htmlFor="ea-notes"
        optional
      >
        <textarea
          id="ea-notes"
          rows={4}
          placeholder={t("application.notes.placeholder")}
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
          {initialAnswers
            ? t("application.submit.update")
            : t("application.submit.create")}
        </Button>
        <p className="mt-2 text-center text-xs text-themed-muted">
          {t("application.footnote")}
        </p>
      </div>
    </form>
  );
}
