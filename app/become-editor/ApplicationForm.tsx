"use client";

/**
 * The editor application form. Colocated with its only page.
 *
 * It validates for UX only — `editorApplicationSchema` in the route is the
 * authority, and every bound here is re-checked there.
 */
import { useCallback, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { COUNTRY_LIST, type CountryCode } from "@/lib/i18n/locales";
import {
  EDITOR_SOFTWARE_OPTIONS,
  EDITOR_TURNAROUND_OPTIONS,
  EDITOR_WEEKLY_CAPACITY_OPTIONS,
  EDITOR_YEARS_OPTIONS,
  type EditorApplicationAnswers,
} from "@/lib/editor/application";

const MAX_PORTFOLIO_LINKS = 5;

const labelClass = "block text-sm font-medium text-themed";
const helpClass = "mt-1 text-xs text-themed-muted";
const selectClass =
  "mt-2 w-full rounded-lg border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-themed";

function blankAnswers(): EditorApplicationAnswers {
  return {
    portfolioUrls: [""],
    yearsEditing: EDITOR_YEARS_OPTIONS[0].value,
    software: [],
    weeklyVideoCapacity: 3,
    turnaround: EDITOR_TURNAROUND_OPTIONS[0].value,
    // ⚠️ DELIBERATELY UNSET. Pre-selecting "United States" would answer "where
    // are you from" on the applicant's behalf and seed the wrong language for
    // everybody who does not notice a select they never touched. `required` on
    // the control is what makes the blank a stop rather than a default.
    country: "" as CountryCode,
  } as EditorApplicationAnswers;
}

export function ApplicationForm({
  initial,
  accountEmail,
  submitLabel,
  onSubmit,
}: {
  initial: EditorApplicationAnswers | null;
  accountEmail: string | null;
  submitLabel: string;
  onSubmit: (answers: EditorApplicationAnswers) => Promise<string | null>;
}) {
  const [answers, setAnswers] = useState<EditorApplicationAnswers>(
    () => initial ?? blankAnswers(),
  );
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const patch = useCallback(
    (next: Partial<EditorApplicationAnswers>) =>
      setAnswers((prev) => ({ ...prev, ...next })),
    [],
  );

  const links = answers.portfolioUrls.length ? answers.portfolioUrls : [""];
  const showsOther = answers.software.includes("OTHER");

  const capacityOptions = useMemo(
    () => EDITOR_WEEKLY_CAPACITY_OPTIONS.map((n) => ({ value: n, label: `${n}` })),
    [],
  );

  const submit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (working) return;
      setWorking(true);
      setError("");
      // Empty rows are a UI artefact of the "add another link" control, never
      // an answer. Stripping them here keeps the server's min(1) honest.
      const cleaned: EditorApplicationAnswers = {
        ...answers,
        portfolioUrls: answers.portfolioUrls
          .map((u) => u.trim())
          .filter(Boolean),
        softwareOther: showsOther ? answers.softwareOther?.trim() : undefined,
      };
      const message = await onSubmit(cleaned);
      if (message) {
        setError(message);
        setWorking(false);
      }
    },
    [answers, onSubmit, showsOther, working],
  );

  return (
    <form onSubmit={submit} className="space-y-6 text-left">
      <div>
        <label className={labelClass} htmlFor="application-country">
          Where are you based?
        </label>
        <p className={helpClass}>
          This sets the language your editor workspace opens in. You can change
          the language any time in Settings.
        </p>
        <select
          id="application-country"
          required
          className={selectClass}
          value={answers.country ?? ""}
          onChange={(e) => patch({ country: e.target.value as CountryCode })}
        >
          <option value="">Select a country</option>
          {COUNTRY_LIST.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <span className={labelClass}>Links to your work</span>
        <p className={helpClass}>
          Drive, YouTube, Vimeo, a personal site. Up to {MAX_PORTFOLIO_LINKS}.
        </p>
        <div className="mt-2 space-y-2">
          {links.map((url, index) => (
            <div key={index} className="flex items-center gap-2">
              <Input
                type="url"
                inputMode="url"
                required={index === 0}
                placeholder="https://"
                aria-label={`Portfolio link ${index + 1}`}
                value={url}
                onChange={(e) => {
                  const next = [...links];
                  next[index] = e.target.value;
                  patch({ portfolioUrls: next });
                }}
              />
              {links.length > 1 ? (
                <button
                  type="button"
                  aria-label={`Remove link ${index + 1}`}
                  className="rounded-md p-2 text-themed-muted hover:text-themed"
                  onClick={() =>
                    patch({
                      portfolioUrls: links.filter((_, i) => i !== index),
                    })
                  }
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
        {links.length < MAX_PORTFOLIO_LINKS ? (
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1 text-xs text-themed-muted hover:text-themed"
            onClick={() => patch({ portfolioUrls: [...links, ""] })}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add another link
          </button>
        ) : null}
      </div>

      <div>
        <label className={labelClass} htmlFor="years-editing">
          How long have you been editing short form video?
        </label>
        <select
          id="years-editing"
          className={selectClass}
          value={answers.yearsEditing}
          onChange={(e) =>
            patch({
              yearsEditing: e.target
                .value as EditorApplicationAnswers["yearsEditing"],
            })
          }
        >
          {EDITOR_YEARS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <fieldset>
        <legend className={labelClass}>What do you edit in?</legend>
        <p className={helpClass}>Pick every one you use.</p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {EDITOR_SOFTWARE_OPTIONS.map((o) => {
            const checked = answers.software.includes(o.value);
            return (
              <label
                key={o.value}
                className="flex items-center gap-2 text-sm text-themed"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    patch({
                      software: checked
                        ? answers.software.filter((s) => s !== o.value)
                        : [...answers.software, o.value],
                    })
                  }
                />
                {o.label}
              </label>
            );
          })}
        </div>
        {showsOther ? (
          <Input
            className="mt-2"
            placeholder="Which software?"
            aria-label="Which other software?"
            maxLength={60}
            required
            value={answers.softwareOther ?? ""}
            onChange={(e) => patch({ softwareOther: e.target.value })}
          />
        ) : null}
      </fieldset>

      <div>
        <label className={labelClass} htmlFor="turnaround">
          How fast do you normally turn a video around?
        </label>
        <select
          id="turnaround"
          className={selectClass}
          value={answers.turnaround}
          onChange={(e) =>
            patch({
              turnaround: e.target
                .value as EditorApplicationAnswers["turnaround"],
            })
          }
        >
          {EDITOR_TURNAROUND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className={labelClass} htmlFor="weekly-capacity">
          How many videos can you edit in a week?
        </label>
        <select
          id="weekly-capacity"
          className={selectClass}
          value={answers.weeklyVideoCapacity}
          onChange={(e) =>
            patch({ weeklyVideoCapacity: Number(e.target.value) })
          }
        >
          {capacityOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className={labelClass} htmlFor="niches">
          Which niches do you know best? (optional)
        </label>
        <Input
          id="niches"
          className="mt-2"
          maxLength={200}
          placeholder="Fitness, finance, beauty"
          value={answers.niches ?? ""}
          onChange={(e) => patch({ niches: e.target.value })}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="timezone">
            Your timezone (optional)
          </label>
          <Input
            id="timezone"
            className="mt-2"
            maxLength={64}
            placeholder="GMT+1"
            value={answers.timezone ?? ""}
            onChange={(e) => patch({ timezone: e.target.value })}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="discord">
            Discord handle (optional)
          </label>
          <Input
            id="discord"
            className="mt-2"
            maxLength={64}
            placeholder="yourname"
            value={answers.discordHandle ?? ""}
            onChange={(e) => patch({ discordHandle: e.target.value })}
          />
        </div>
      </div>

      <div>
        <label className={labelClass} htmlFor="notes">
          Anything else we should know? (optional)
        </label>
        <textarea
          id="notes"
          rows={4}
          maxLength={1000}
          className={selectClass}
          value={answers.notes ?? ""}
          onChange={(e) => patch({ notes: e.target.value })}
        />
      </div>

      {/* ⚠️ THIS SENTENCE HAS TO MATCH WHAT THE SYSTEM ACTUALLY SENDS. It used
          to say "We reply to <address>" while approve AND decline sent nothing
          at all. `reviewEditorApplication` (lib/editor/provisioning.ts) now
          enqueues the approval email, so approval is promised and kept. There
          is still no decline email, so no reply is promised for one — say
          "when you're approved", never "we reply". */}
      {accountEmail ? (
        <p className="text-xs text-themed-muted">
          We email <span className="text-themed">{accountEmail}</span> as soon
          as you&apos;re approved. That is the address on your Ripple account.
          Change it in your settings if it is wrong.
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}

      <Button type="submit" className="w-full" isLoading={working}>
        {submitLabel}
      </Button>
    </form>
  );
}
