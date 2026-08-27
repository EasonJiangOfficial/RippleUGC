"use client";

/**
 * VaCalendarSubscribeCard — "Add to Google Calendar" on /va/today
 * (ultra-workflow-v2.md §4b, Increment 7).
 *
 * Surfaces the VA's PERSONAL subscribable ICS feed URL so they can sync their
 * warmup runsheet into Google/Apple Calendar ONCE and have it auto-refresh. The
 * signed URL carries a secret token, so it is fetched CLIENT-SIDE from the authed
 * GET /api/va/calendar-url only on demand (button click) — never embedded in
 * server-rendered HTML. Reuses GlassCard + existing lucide icons.
 */
import { useCallback, useState } from "react";
import { CalendarPlus, Check, Copy, ExternalLink } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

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

export function VaCalendarSubscribeCard() {
  const [state, setState] = useState<LoadState>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const armTimeout = useUnmountSafeTimeout();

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
      armTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [armTimeout]);

  return (
    <GlassCard className="space-y-3">
      <div className="flex items-center gap-2">
        <CalendarPlus className="h-4 w-4 text-themed-dim" />
        <h2 className="text-caption text-themed">Sync to your calendar</h2>
      </div>
      <p className="text-xs text-[var(--glass-text-muted)]">
        Subscribe once and every warmup block appears in Google or Apple Calendar,
        auto-refreshing as your runsheet updates.
      </p>

      {state.kind === "idle" && (
        <button
          type="button"
          onClick={reveal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)]"
        >
          <CalendarPlus className="h-3.5 w-3.5" />
          Set up calendar sync
        </button>
      )}

      {state.kind === "loading" && (
        <div className="flex items-center gap-2 text-xs text-[var(--glass-text-muted)]">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={32} />
          Generating your feed link…
        </div>
      )}

      {state.kind === "error" && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--color-danger)]">{state.message}</p>
          <button
            type="button"
            onClick={reveal}
            className="text-xs font-medium text-[var(--color-primary)] hover:underline"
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Add to Google Calendar
          </a>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-md border border-[var(--glass-border)] bg-[var(--surface-hover)] px-2 py-1.5 text-[11px] text-[var(--glass-text-muted)]">
                {state.urls.webcalUrl}
              </code>
              <button
                type="button"
                onClick={() => copy(state.urls.webcalUrl)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--glass-border)] px-2 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="text-[11px] text-[var(--glass-text-dim)]">
              In Google Calendar: Other calendars → From URL → paste. In Apple
              Calendar: File → New Calendar Subscription.
            </p>
          </div>
        </div>
      )}
    </GlassCard>
  );
}
