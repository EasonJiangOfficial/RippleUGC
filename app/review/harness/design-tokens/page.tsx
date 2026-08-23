import { notFound } from "next/navigation";
import { Badge } from "@/components/shadcn/badge";
import { Button } from "@/components/shadcn/button";
import { Input } from "@/components/shadcn/input";

/**
 * Visual-verification harness — THE DESIGN TOKEN FOUNDATION.
 *
 * Renders the whole system on one page: the surface ladder, the text ladder,
 * the accent, the semantic status trio, the type scale, the radius
 * vocabulary, and every control variant. This is how the owner and every
 * later redesign phase check the foundation at a glance — if a surface looks
 * wrong three phases from now, look here first to see whether the token or
 * the component is at fault.
 *
 * Contract: docs/design/RIPPLE-LINEAR-SPEC.md.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It holds no data and makes no query.
 */

/* THREE rungs, not four. --surface-3 / --surface-hover is a translucent
   interaction TINT that composites onto whichever rung it lands on, so it
   has no fixed place in a ladder — listing it as the fourth step made the
   light ladder appear to climb #f1f2f4 -> #f8f9fa -> #ffffff and then DROP
   to #ebecee, which on a 390px column reads grey, invisible, white, grey.
   It gets its own section below, shown layered on each rung. */
const SURFACES = [
  { token: "--background", alias: "--surface-0", role: "Page canvas" },
  { token: "--surface", alias: "--surface-1", role: "Cards, nav containers" },
  { token: "--surface-secondary", alias: "--surface-2", role: "Elevated / nested panels" },
] as const;

const TEXTS = [
  { cls: "text-themed", token: "--foreground", role: "Primary" },
  { cls: "text-themed-body", token: "--text-body", role: "Body" },
  { cls: "text-themed-muted", token: "--glass-text-muted", role: "Muted" },
  { cls: "text-themed-dim", token: "--glass-text-dim", role: "Faint (decorative only)" },
] as const;

const STATUS = [
  { token: "--color-success", label: "Succeeded" },
  { token: "--color-warning", label: "Needs attention" },
  { token: "--color-danger", label: "Failed" },
] as const;

const TYPE = [
  { cls: "text-display", label: "Display 72 / 510" },
  { cls: "text-hero", label: "Hero 64 / 510" },
  { cls: "text-heading-1", label: "Heading 1 48 / 510" },
  { cls: "text-heading-2", label: "Heading 2 32 / 400" },
  { cls: "text-heading-3", label: "Heading 3 24 / 400" },
  { cls: "text-body-lg", label: "Body emphasis 20 / 590" },
  { cls: "text-body", label: "Body 16 / 400" },
  { cls: "text-body-sm", label: "Body small 15 / 400" },
  { cls: "text-caption", label: "Caption 13 / 400" },
  { cls: "text-control", label: "Control 13 / 400" },
  { cls: "text-label", label: "Label 12 / 400" },
  { cls: "text-micro", label: "Micro 10 / 510" },
] as const;

const RADII = [
  { cls: "rounded-xl", label: "12 card" },
  { cls: "rounded-lg", label: "6 button" },
  { cls: "rounded-md", label: "6 input" },
  { cls: "rounded-sm", label: "4 badge" },
  { cls: "rounded-full", label: "9999 pill" },
] as const;

const WEIGHTS = [
  { cls: "font-normal", label: "normal 400" },
  { cls: "font-medium", label: "medium 510" },
  { cls: "font-semibold", label: "semibold 538" },
  { cls: "font-bold", label: "bold 590 (the ceiling)" },
] as const;

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-heading-3 text-themed">{title}</h2>
        {note ? <p className="mt-1 text-caption text-themed-muted">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="surface-card p-6">{children}</div>;
}

export default function DesignTokensHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-8 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-5xl space-y-12">
        <header className="space-y-2">
          <p className="text-micro uppercase text-themed-dim">Harness</p>
          <h1 className="text-heading-2 text-themed">Design token foundation</h1>
          <p className="text-body-sm text-themed-muted">
            Ripple x Linear. Both themes, one token set. Blue is the only
            chromatic colour; every other step is greyscale, and elevation
            comes from hairlines rather than shadows.
          </p>
        </header>

        <Section
          title="Surface ladder"
          note="Three rungs: 0 canvas, 1 card, 2 nested panel. Each step is separated by a hairline, never a shadow. These swatches sit directly on the canvas, not inside a panel, so rung 1 shows its own body rather than only its hairline."
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {SURFACES.map((s) => (
              <div
                key={s.token}
                className="rounded-lg border border-themed p-4"
                style={{ background: `var(${s.token})` }}
              >
                <p className="text-control text-themed">{s.role}</p>
                <p className="mt-2 font-mono text-micro text-themed-muted">{s.token}</p>
                <p className="font-mono text-micro text-themed-dim">{s.alias}</p>
              </div>
            ))}
          </div>
        </Section>

        <Section
          title="Interaction tint"
          note="--surface-hover / --surface-3 is a tint layered ON a rung, not a rung of its own. Each pair below is the same rung, plain on the left and tinted on the right."
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {SURFACES.map((s) => (
              <div
                key={s.token}
                className="overflow-hidden rounded-lg border border-themed"
                style={{ background: `var(${s.token})` }}
              >
                <div className="grid grid-cols-2">
                  <div className="p-4">
                    <p className="text-control text-themed">Rest</p>
                  </div>
                  <div className="p-4" style={{ background: "var(--surface-hover)" }}>
                    <p className="text-control text-themed">Hover</p>
                  </div>
                </div>
                <p className="border-t border-themed px-4 py-2 font-mono text-micro text-themed-muted">
                  {s.alias} + --surface-3
                </p>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Borders" note="Elevation comes from these, never from a shadow.">
          <Panel>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-themed p-4">
                <p className="text-control text-themed">Hairline border</p>
                <p className="font-mono text-micro text-themed-muted">--hairline / --border-hairline</p>
              </div>
              <div className="rounded-lg border border-themed-strong p-4">
                <p className="text-control text-themed">Strong border</p>
                <p className="font-mono text-micro text-themed-muted">--border-strong</p>
              </div>
            </div>
          </Panel>
        </Section>

        <Section title="Text ladder" note="Four tiers. Faint is decorative only and never carries the sole copy of a fact.">
          <Panel>
            <ul className="space-y-3">
              {TEXTS.map((t) => (
                <li key={t.token} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className={`text-body-sm ${t.cls}`}>
                    {t.role}: the quick brown fox jumps over the lazy dog 0123456789
                  </span>
                  <span className="font-mono text-micro text-themed-dim">{t.token}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>

        <Section title="The accent" note="One filled blue element per view. Everything else is neutral.">
          <Panel>
            <div className="flex flex-wrap items-center gap-3">
              <Button>Primary action</Button>
              <Button variant="outline">Ghost</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Text</Button>
              <Button variant="link">Link button</Button>
              <Button size="compact" variant="outline">Compact</Button>
              <Button size="touch" variant="outline">Touch 44px</Button>
              <Button disabled>Disabled</Button>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button type="button" className="glass-button-primary text-control px-3 py-2">
                .glass-button-primary
              </button>
              <button type="button" className="glass-button text-control text-themed px-3 py-2">
                .glass-button
              </button>
              <span className="bg-primary-tint border border-primary-tint text-primary rounded-md px-2 py-1 text-control">
                .bg-primary-tint
              </span>
              <a href="#accent" className="text-control text-[var(--link)] underline-offset-4 hover:underline">
                A link uses --link
              </a>
            </div>
          </Panel>
        </Section>

        <Section title="Inputs" note="Defined by the edge, not by a fill. Focus is the accent ring.">
          <Panel>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input placeholder="shadcn Input placeholder" />
              <input className="glass-input w-full px-3 py-2 text-body-sm" placeholder=".glass-input placeholder" />
              <Input defaultValue="Filled value" />
              <Input disabled placeholder="Disabled" />
            </div>
          </Panel>
        </Section>

        <Section title="Badges" note="Greyscale by default. A badge is never the accent unless it reports state.">
          <Panel>
            <div className="flex flex-wrap items-center gap-2">
              <Badge>Default</Badge>
              <Badge variant="secondary">Secondary</Badge>
              <Badge variant="outline">Outline</Badge>
              <Badge variant="destructive">Destructive</Badge>
              <span className="rounded-full border border-themed px-2 py-0.5 text-label text-themed-muted">
                Pill
              </span>
            </div>
          </Panel>
        </Section>

        <Section title="Status colours" note="State only, never decoration. Each clears WCAG AA as text and as its own 15% tint plate.">
          <Panel>
            <div className="grid gap-3 sm:grid-cols-3">
              {STATUS.map((s) => (
                <div
                  key={s.token}
                  className="rounded-lg border p-4"
                  style={{
                    background: `color-mix(in srgb, var(${s.token}) 15%, transparent)`,
                    borderColor: `color-mix(in srgb, var(${s.token}) 32%, transparent)`,
                  }}
                >
                  <p className="text-control" style={{ color: `var(${s.token})` }}>
                    {s.label}
                  </p>
                  <p className="mt-1 font-mono text-micro" style={{ color: `var(${s.token})` }}>
                    {s.token}
                  </p>
                </div>
              ))}
            </div>
          </Panel>
        </Section>

        <Section title="Type scale" note="Eleven roles. Nothing above weight 590.">
          <Panel>
            <div className="space-y-4">
              {TYPE.map((t) => (
                <div key={t.cls} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <span className={`${t.cls} text-themed`}>Ripple</span>
                  <span className="font-mono text-micro text-themed-dim">.{t.cls} · {t.label}</span>
                </div>
              ))}
              <div className="border-t border-themed pt-4">
                <p className="text-mono-data font-mono text-themed">
                  .text-mono-data 0123456789 ID-8f21c0 CMD+K
                </p>
              </div>
            </div>
          </Panel>
        </Section>

        <Section title="Weights" note="The scale is capped at 590, so font-bold and font-black cannot exceed it.">
          <Panel>
            <div className="space-y-2">
              {WEIGHTS.map((w) => (
                <p key={w.cls} className={`text-body ${w.cls} text-themed`}>
                  {w.label} · the quick brown fox
                </p>
              ))}
            </div>
          </Panel>
        </Section>

        <Section title="Radius vocabulary" note="Five values and nothing else.">
          <Panel>
            <div className="flex flex-wrap gap-4">
              {RADII.map((r) => (
                <div key={r.cls} className="space-y-2">
                  <div className={`h-20 w-28 border border-themed-strong bg-[var(--surface-secondary)] ${r.cls}`} />
                  <p className="font-mono text-micro text-themed-muted">{r.label}</p>
                </div>
              ))}
            </div>
          </Panel>
        </Section>

        <Section title="Elevation" note="A hairline for anything on the page. The one drop shadow is for things that genuinely float.">
          <Panel>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="surface-card p-4">
                <p className="text-control text-themed">.surface-card</p>
                <p className="mt-1 text-caption text-themed-muted">Hairline, no shadow.</p>
              </div>
              <div className="glass-panel overlay-shadow p-4">
                <p className="text-control text-themed">.glass-panel .overlay-shadow</p>
                <p className="mt-1 text-caption text-themed-muted">
                  Dropdowns, popovers, modals, toasts.
                </p>
              </div>
            </div>
          </Panel>
        </Section>

        <Section title="Chart set" note="Four low-saturation hues, two steps each: blue, teal, violet, amber. Blue stays the only accent for actions, but a chart encodes categories rather than signalling where to click, so spec section 2 lets it carry extra hues. Eight tints of one blue could not clear 3 to 1.">
          <Panel>
            <div className="flex h-24 items-end gap-2">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => (
                <div
                  key={n}
                  className="flex-1 rounded-sm"
                  style={{ background: `var(--chart-${n})`, height: `${100 - i * 9}%` }}
                />
              ))}
            </div>
            <p className="mt-3 font-mono text-micro text-themed-dim">--chart-1 … --chart-8 · every series clears 3:1 on its own ground in both themes</p>
          </Panel>
        </Section>
      </div>
    </div>
  );
}
