"use client";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

const SIZES = [12, 14, 16, 18, 24, 32, 48, 64, 96];

export function LoadingMarkHarness() {
  return (
    <main className="min-h-screen bg-background p-10 text-foreground">
      <h1 className="mb-1 text-sm font-medium uppercase tracking-[0.18em] text-muted-foreground">
        Loading mark
      </h1>
      <p className="mb-10 max-w-xl text-xs text-muted-foreground">
        A drop every 800ms. One crest per drop, constant speed, dying to
        geometric spreading and viscous damping.
      </p>

      <div data-testid="mark-sizes" className="flex flex-wrap items-end gap-10">
        {SIZES.map((s) => (
          <div key={s} className="flex flex-col items-center gap-3">
            <RippleLoader size={s} hideLabel />
            <span className="text-[10px] tabular-nums text-muted-foreground">{s}px</span>
          </div>
        ))}
      </div>

      <div data-testid="mark-context" className="mt-12 flex flex-wrap items-center gap-8">
        <RippleLoader size={18} />
        <RippleLoader size={24} label="SAVING" />
        <Button isLoading>Publishing</Button>
        <Button variant="secondary" isLoading>
          Saving draft
        </Button>
        <span className="inline-flex items-center gap-2 text-[13px] text-foreground">
          <RippleLoader hideLabel size={14} color="current" />
          Checking your connected accounts…
        </span>
      </div>

      <div
        data-testid="mark-panel"
        className="relative mt-12 h-[360px] w-full overflow-hidden rounded-[12px] border border-[var(--glass-border)]"
      >
        <RippleLoader variant="drop" className="absolute" />
      </div>
    </main>
  );
}
