"use client";

/**
 * AdminDiscordHealthCard — the live, READ-ONLY Discord health panel.
 *
 * ═══ WHAT THIS IS FOR ══════════════════════════════════════════════════════
 * On 2026-08-14 three separate things were broken and NOT ONE of them showed
 * anywhere in Ripple: the bot was not in the guild at all, a category denied it
 * access, and the bot's own role sat below the roles it must grant. Finding
 * them took an hour of hand-rolled API probing. Every one of them is a red row
 * here, with the specific fix on the row.
 *
 * ═══ INFORMATION DESIGN, BECAUSE THIS IS AN OPERATIONS PANEL ═══════════════
 * - **A failing row reads at a glance.** FAIL rows come first, carry a 2px
 *   danger edge down their left side, and state the fix inline. You should not
 *   have to read a passing row to find a failing one.
 * - **Status NEVER depends on colour alone.** Every row's state is a 7px
 *   square dot PLUS a micro caps word (PASS / FAIL / CANNOT TELL). The
 *   word is the signal; the colour only reinforces it. Printed in greyscale,
 *   read by a colour-blind operator, or rendered before the theme resolves,
 *   the row still says what it means.
 * - **Three states, never two.** A check that could not run renders as CANNOT
 *   TELL, which is visually distinct from both PASS and FAIL. "We could not
 *   tell" and "it is broken" send an operator to two different places, and
 *   collapsing them is how a green dashboard hides an outage.
 *
 * ⚠️ NO SECRET IS EVER RENDERED. The API returns env vars as `{ name, set }`
 * and this component has no other source; there is no code path here that
 * could print a token even if the response carried one.
 *
 * ⚠️ RUNS ON A CLICK. The checks make up to seven live Discord requests, so
 * they are not wired to mount. Before the first run the panel is explicitly
 * "not run yet" — which is neither pass nor fail.
 */

import { useCallback, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type {
  DiscordCheckState,
  DiscordHealthCheck,
  DiscordHealthReport,
} from "@/lib/discord/health";

/**
 * The word carries the meaning; the colour only reinforces it. Order matters:
 * FAIL first, so a broken row cannot be buried under a wall of green.
 */
const STATE_META: Record<
  DiscordCheckState,
  { readonly word: string; readonly color: string; readonly rank: number }
> = {
  fail: { word: "Fail", color: "var(--color-danger)", rank: 0 },
  unknown: { word: "Cannot tell", color: "var(--color-warning)", rank: 1 },
  pass: { word: "Pass", color: "var(--color-success)", rank: 2 },
};

function StatusMark({ state }: { state: DiscordCheckState }) {
  const meta = STATE_META[state];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {/* 7px square. Never a filled pill (docs/design/ripple-v2-visual-spec.md). */}
      <span
        aria-hidden
        className="inline-block h-[7px] w-[7px]"
        style={{ backgroundColor: meta.color }}
      />
      <span
        className="text-[11px] font-semibold uppercase tracking-[0.14em]"
        style={{ color: meta.color }}
      >
        {meta.word}
      </span>
    </span>
  );
}

function CheckRow({ check }: { check: DiscordHealthCheck }) {
  const failing = check.state === "fail";
  return (
    <li
      data-testid={`discord-health-row-${check.id}`}
      data-state={check.state}
      className={
        "flex flex-col gap-1.5 border-b border-themed py-3 last:border-b-0 " +
        (failing
          ? "border-l-2 border-l-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_6%,transparent)] pl-3"
          : "")
      }
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-body-sm font-medium text-themed">{check.label}</span>
        <StatusMark state={check.state} />
      </div>
      <p className="text-xs leading-relaxed text-themed-muted">{check.detail}</p>
      {check.fix ? (
        <p className="text-xs leading-relaxed text-themed">
          <span className="mr-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            Fix
          </span>
          {check.fix}
        </p>
      ) : null}
    </li>
  );
}

export interface AdminDiscordHealthCardProps {
  /**
   * GET endpoint returning a {@link DiscordHealthReport}. Defaults to the real
   * admin route; the visual harness points it at a fixture so every state
   * (pass, fail, cannot tell, rate limited) can be SEEN without a broken guild
   * to reproduce against.
   */
  apiBase?: string;
}

export function AdminDiscordHealthCard({
  apiBase = "/api/admin/discord-health",
}: AdminDiscordHealthCardProps = {}) {
  const [report, setReport] = useState<DiscordHealthReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(apiBase);
      if (!res.ok) throw new Error(`The health check request failed (HTTP ${res.status}).`);
      setReport((await res.json()) as DiscordHealthReport);
    } catch (err) {
      // A failed RUN is not a failed CHECK. The previous report (if any) is
      // left standing rather than being replaced by a wall of red that
      // describes this fetch, not Discord.
      setError(err instanceof Error ? err.message : "The health check request failed.");
    } finally {
      setRunning(false);
    }
  }, [apiBase]);

  const checks = report
    ? [...report.checks].sort(
        (a, b) => STATE_META[a.state].rank - STATE_META[b.state].rank,
      )
    : [];
  const count = (state: DiscordCheckState) =>
    checks.filter((c) => c.state === state).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-xs leading-relaxed text-themed-muted">
          Reads Ripple&apos;s own Discord server live and reports what is wrong,
          with the fix on the row. Nothing here writes to Discord: every finding
          is corrected by hand in Discord&apos;s own settings.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          isLoading={running}
          disabled={running}
          onClick={run}
        >
          <ShieldCheck className="mr-2 h-4 w-4" aria-hidden />
          {running ? "Checking…" : report ? "Run again" : "Run checks"}
        </Button>
      </div>

      {error ? (
        <p
          data-testid="discord-health-error"
          className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-3 text-label text-themed"
        >
          {error} Nothing below was refreshed, so it may be out of date.
        </p>
      ) : null}

      {!report ? (
        <p
          data-testid="discord-health-idle"
          className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-label text-themed-muted"
        >
          Not run yet. These checks call Discord live, so they only run when you
          ask for them.
        </p>
      ) : (
        <>
          {report.rateLimited ? (
            <p
              data-testid="discord-health-rate-limited"
              className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-3 text-label text-themed"
            >
              Discord rate limited part of this run. The rows it could not
              answer read &quot;cannot tell&quot;, not &quot;fail&quot;. Wait a
              moment and run again.
            </p>
          ) : null}

          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            <span className="tabular-nums">{count("fail")}</span> failing ·{" "}
            <span className="tabular-nums">{count("unknown")}</span> cannot tell ·{" "}
            <span className="tabular-nums">{count("pass")}</span> passing
          </p>

          <ul className="border-t border-themed">
            {checks.map((check) => (
              <CheckRow key={check.id} check={check} />
            ))}
          </ul>

          <div className="space-y-2 border-t border-themed pt-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              Environment variables · {report.environment}
            </p>
            <p className="text-xs leading-relaxed text-themed-muted">
              Presence only, never a value. A running process can read only its
              own environment, so this describes{" "}
              {report.environment} and cannot
              speak for any other deployment.
            </p>
            <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {report.envVars.map((v) => (
                <li
                  key={v.name}
                  data-testid={`discord-env-${v.name}`}
                  className="flex items-baseline justify-between gap-3 border-b border-themed py-1"
                >
                  <span className="break-all font-mono text-xs text-themed">
                    {v.name}
                  </span>
                  <span
                    className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em]"
                    style={{
                      color: v.set
                        ? "var(--color-success)"
                        : "var(--glass-text-muted)",
                    }}
                  >
                    {v.set ? "Set" : "Not set"}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
            Checked {new Date(report.checkedAt).toLocaleString()}
          </p>
        </>
      )}
    </div>
  );
}
