"use client";

/**
 * Visual-verification harness for the inline RippleLoader in every combination
 * that E2 is about (2026-07-30).
 *
 * The defect: with `prefers-reduced-motion: reduce` AND `hideLabel`, the inline
 * loader rendered an EMPTY span — every animated element removed and the only
 * fallback (the caption) suppressed. `hideLabel` is what every migrated Spinner
 * and every Button in its isLoading state passes, so a reduce-motion user's
 * loading indicator simply vanished once the media query resolved after mount.
 *
 * This page is deliberately built out of the REAL components — RippleLoader,
 * the real Spinner, the real Button — rather than a copy, so the screenshot is
 * evidence about what ships. The capture script visits it twice: once with
 * reduced motion emulated and once without.
 */
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[86px] flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
        {title}
      </div>
      <div className="flex flex-1 items-center gap-4">{children}</div>
    </div>
  );
}

export function LoadingIndicators() {
  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <h1 className="mb-1 text-lg font-semibold">Inline loading indicators</h1>
      <p className="mb-5 text-sm text-muted-foreground">
        Every cell must show a visible indicator, with and without reduced
        motion, in both themes.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Cell title="hideLabel (the regression)">
          <RippleLoader hideLabel />
        </Cell>
        <Cell title="with label">
          <RippleLoader label="LOADING" />
        </Cell>
        <Cell title="hideLabel · color=current">
          <span className="text-foreground">
            <RippleLoader hideLabel color="current" />
          </span>
        </Cell>
        <Cell title="size 36">
          <RippleLoader hideLabel size={36} />
        </Cell>
        <Cell title="size 12 (in-button scale)">
          <RippleLoader hideLabel size={12} />
        </Cell>
        <Cell title="on a dark surface (color=current inherits white)">
          {/* Literal rgb() rather than `bg-zinc-900 text-white`: this app's
              zinc palette tokens are only defined under `.dark`, so the utility
              classes resolve to nothing in the light theme and the whole tile
              (and therefore the evidence) disappears. */}
          <div
            className="flex items-center gap-2 rounded px-3 py-2"
            style={{ background: "rgb(24, 24, 27)", color: "rgb(255, 255, 255)" }}
          >
            <RippleLoader hideLabel color="current" />
            <span className="text-xs">Uploading</span>
          </div>
        </Cell>

        <Cell title="Spinner (migrated consumer)">
          <Spinner />
        </Cell>
        <Cell title="Button isLoading — primary">
          <Button isLoading>Save changes</Button>
        </Cell>
        <Cell title="Button isLoading — secondary">
          <Button variant="secondary" isLoading>
            Remove
          </Button>
        </Cell>
      </div>
    </div>
  );
}
