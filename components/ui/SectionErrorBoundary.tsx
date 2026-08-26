"use client";

/**
 * SectionErrorBoundary — lose ONE section, not the page.
 *
 * ── Why this exists (production, 2026-08-09) ────────────────────────────────
 * A creator reported /posts/create rendering nothing but "Something went
 * wrong". A route-level `error.tsx` is the right backstop for a broken ROUTE,
 * but it is the wrong granularity for a working surface: /posts/create is
 * where creators do their actual job, and it composes half a dozen
 * independently-fetched panels (the composer, the planner table, the campaigns
 * surface, the workspace hub). One panel meeting a payload it did not expect
 * should cost the creator that panel — not the composer, not their planner,
 * not the page.
 *
 * React error boundaries must be class components; that is the only reason
 * this is a class in a codebase of function components.
 *
 * ── It also answers "which part broke?" ─────────────────────────────────────
 * The route boundary reports a stack and a pathname, which is how the original
 * report cost a day of bisection. This reports the SECTION NAME as the first
 * line of the componentStack (`[section:planner]`), through the same
 * `reportClientError` pipeline `app/error.tsx` already uses, so the alert says
 * WHERE before anyone opens an editor. `route` is left as the real pathname so
 * the alert still groups under the page.
 *
 * NOT a substitute for guarding the payload. A section that renders its
 * fallback is still a bug — this is what stops that bug taking the rest of the
 * screen with it.
 */

import React from "react";
import { reportClientError } from "@/lib/client-report";

export interface SectionErrorBoundaryProps {
  /**
   * Stable, human id for the section, e.g. "planner". Appears in telemetry
   * and, capitalised by the caller's `label`, nowhere in the UI — the fallback
   * copy is written for the creator, not for us.
   */
  readonly name: string;
  /** What the creator lost, in their words: "the planner", "this composer". */
  readonly label: string;
  readonly children: React.ReactNode;
}

interface SectionErrorBoundaryState {
  /** Bumped on retry so the whole subtree remounts with fresh state. */
  readonly attempt: number;
  readonly failed: boolean;
}

export class SectionErrorBoundary extends React.Component<
  SectionErrorBoundaryProps,
  SectionErrorBoundaryState
> {
  override state: SectionErrorBoundaryState = { attempt: 0, failed: false };

  static getDerivedStateFromError(): Partial<SectionErrorBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(
    error: Error,
    errorInfo: { componentStack?: string | null },
  ): void {
    reportClientError("route-error", error, {
      componentStack: `[section:${this.props.name}]\n${errorInfo.componentStack ?? ""}`,
    });
  }

  private readonly retry = (): void => {
    this.setState((prev) => ({ attempt: prev.attempt + 1, failed: false }));
  };

  override render(): React.ReactNode {
    if (!this.state.failed) {
      // `key` on the retry counter: remounting is the point of "Try again" —
      // a child that threw while deriving from state must not be handed that
      // same state back.
      return (
        <React.Fragment key={this.state.attempt}>
          {this.props.children}
        </React.Fragment>
      );
    }

    return (
      <div
        role="alert"
        data-testid={`section-error-${this.props.name}`}
        // V2.1 palette: this file arrived from production on raw `amber-500`,
        // which the ratchet in __tests__/design/no-hardcoded-palette.test.ts
        // forbids. Converted to the warning token rather than allowlisted —
        // the same call the last catch-up made for the reminder cards. The
        // mix percentages match the border/40 + bg/10 it replaces.
        className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-4 py-4"
      >
        <p className="text-sm text-themed">
          We couldn&apos;t show {this.props.label}. Nothing was lost — your
          posts and UGC deals are safe, and the rest of this page still works.
        </p>
        <button
          type="button"
          onClick={this.retry}
          className="mt-3 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-black/5 dark:hover:bg-white/5"
        >
          Try again
        </button>
      </div>
    );
  }
}
