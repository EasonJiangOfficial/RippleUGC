"use client";

/**
 * VaCalendarSubscribeCard — "Add to Google Calendar" on /va/today
 * (ultra-workflow-v2.md §4b, Increment 7).
 *
 * Surfaces the VA's PERSONAL subscribable ICS feed URL so they can sync their
 * warmup runsheet into Google/Apple Calendar ONCE and have it auto-refresh. The
 * signed URL carries a secret token, so it is fetched CLIENT-SIDE from the authed
 * GET /api/va/calendar-url only on demand (button click) — never embedded in
 * server-rendered HTML.
 *
 * V2.1: flat card + hairline; the feed URL is mono data on the secondary
 * surface (it was `bg-black/20`, which was invisible in Day and muddy in Night).
 */
import { useCallback, useState } from "react";
import { CalendarPlus, Check, Copy, ExternalLink } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";

interface CalendarUrls {
  readonly httpsUrl: string;
  readonly webcalUrl: string;
  readonly googleAddUrl: string;
}

type LoadState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly urls: CalendarUrls }
  | { readonly kind: "error"; readonly message: string };

/** The canonical V2.1 primary (globals.css) at the spec's 36px control height. */
const PRIMARY_CLASS =
  "glass-button-primary inline-flex h-9 items-center gap-1.5 px-4 text-body-sm font-medium";

export function VaCalendarSubscribeCard() {
  const [state, setState] = useState<LoadState>({ kind: "idle" });
  const [copied, setCopied] = useState(false);

  const reveal = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await fetch("/api/va/calendar-url");
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const urls = (await res.json()) as CalendarUrls;
      setState({ kind: "ready", urls });
    } catch (e) {
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : "Something went wrong",
      });
    }
  }, []);

  const copy = useCallback(async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, []);

  return (
    <div className="surface-card space-y-3 p-5">
      <div className="flex items-center gap-2">
        <CalendarPlus className="h-5 w-5 text-themed-muted" />
        <h2 className="text-heading-3 text-themed">Sync to your calendar</h2>
      </div>
      <p className="text-body-sm text-themed-muted">
        Subscribe once and every warmup block appears in Google or Apple Calendar,
        auto-refreshing as your runsheet updates.
      </p>

      {state.kind === "idle" && (
        <button type="button" onClick={reveal} className={PRIMARY_CLASS}>
          <CalendarPlus className="h-3.5 w-3.5" />
          Set up calendar sync
        </button>
      )}

      {state.kind === "loading" && (
        <div className="flex items-center gap-2 text-body-sm text-themed-muted">
          <Spinner size="sm" />
          Generating your feed link…
        </div>
      )}

      {state.kind === "error" && (
        <div className="space-y-2">
          <p className="text-body-sm text-[var(--color-danger)]">{state.message}</p>
          <button
            type="button"
            onClick={reveal}
            className="text-body-sm font-medium text-[var(--link)] hover:underline"
          >
            Try again
          </button>
        </div>
      )}

      {state.kind === "ready" && (
        <div className="space-y-3">
          <a
            href={state.urls.googleAddUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={PRIMARY_CLASS}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Add to Google Calendar
          </a>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate border border-[var(--hairline)] bg-[var(--surface-secondary)] px-2 py-1.5 font-mono text-mono-data text-themed-muted">
                {state.urls.webcalUrl}
              </code>
              <button
                type="button"
                onClick={() => copy(state.urls.webcalUrl)}
                className="glass-button inline-flex h-9 shrink-0 items-center gap-1.5 px-3 text-body-sm font-medium text-themed"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="text-body-sm text-themed-dim">
              In Google Calendar: Other calendars → From URL → paste. In Apple
              Calendar: File → New Calendar Subscription.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
