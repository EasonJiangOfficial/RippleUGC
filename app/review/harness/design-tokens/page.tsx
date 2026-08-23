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
  { cls: "text-display", label: "Display 72 / 700 / -0.028em" },
  { cls: "text-hero", label: "Hero 64 / 700 / -0.030em" },
  { cls: "text-heading-1", label: "Heading 1 48 / 700 / -0.035em" },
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
  { cls: "rounded-lg", label: "8 button" },
  { cls: "rounded-md", label: "8 input" },
  { cls: "rounded-sm", label: "4 badge" },
  { cls: "rounded-full", label: "9999 pill" },
] as const;

const WEIGHTS = [
  { cls: "font-normal", label: "normal 400" },
  { cls: "font-medium", label: "medium 510" },
  { cls: "font-semibold", label: "semibold 538" },
  { cls: "font-bold", label: "bold 590 (the utility ceiling)" },
] as const;

/* The accent cast (docs/design/NOTION-LAYER.md). Surfaces and pills only —
   there is deliberately no button, no link and no focus ring in this
   section. Each panel paints its own ink token, so what is on screen is the
   pairing __tests__/design/accent-cast-contrast.test.ts measures.

   Seven, not the reference's eight: --accent-signal was dropped because it
   read as a giant primary button. The guard test now enforces a minimum
   distance from the action blue, so it cannot be re-added quietly. */
const CAST = [
  { name: "marigold", role: "Feature panel" },
  { name: "coral", role: "Feature panel" },
  { name: "saffron", role: "Feature panel" },
  { name: "vermillion", role: "Feature panel" },
  { name: "sky", role: "Feature panel" },
  { name: "midnight", role: "Deep panel" },
  { name: "mocha", role: "Feature panel" },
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
            Ripple x Linear, with the Notion layer on top. Linear decides the
            skeleton, Notion decides the skin: the ladder is warm paper rather
            than cool grey, the accent cast is allowed on surfaces and pills,
            and display type reaches 700. Density is unchanged, blue is still
            the only action colour, and elevation still comes from hairlines
            rather than shadows.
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

        <Section
          title="The accent cast"
          note="Surfaces and pills only. Never a button fill, never a focus ring, never an active nav indicator, never a link — blue stays the only action colour. Each panel carries its own ink token, so the pairing shown here is the pairing the guard test measures. Light values come from the reference, minus its signal blue, which read as a primary button; the dark values were derived by holding each hue angle and re-targeting lightness for the near-black substrate."
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {CAST.map((a) => (
              <div
                key={a.name}
                className="rounded-xl p-4"
                style={{
                  background: `var(--accent-${a.name})`,
                  color: `var(--accent-${a.name}-ink)`,
                  border: `1px solid color-mix(in srgb, var(--accent-${a.name}-ink) 18%, transparent)`,
                }}
              >
                <p className="text-control">{a.role}</p>
                <p className="mt-6 text-body-sm">The quick brown fox</p>
                <p className="mt-1 font-mono text-micro">--accent-{a.name}</p>
              </div>
            ))}
          </div>
          <div
            className="rounded-xl border border-themed p-4"
            style={{ background: "var(--accent-sky-tint)" }}
          >
            <p className="text-control text-themed">Ghost wash</p>
            <p className="mt-2 text-body-sm text-themed-body">
              --accent-sky-tint has no ink token and no body of its own. It carries
              ordinary foreground text and is held apart from the page by its cast
              and a hairline, not by a value step.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {CAST.map((a) => (
              <span
                key={a.name}
                className="rounded-full px-3 py-1 text-label"
                style={{
                  background: `var(--accent-${a.name})`,
                  color: `var(--accent-${a.name}-ink)`,
                }}
              >
                {a.name}
              </span>
            ))}
          </div>
        </Section>

        <Section
          title="Motion"
          note="200ms ease is the default for hovers and state transitions. Hover any swatch. Under prefers-reduced-motion the duration token drops to 0ms, so every consumer stops at once."
        >
          <Panel>
            <div className="flex flex-wrap gap-3">
              {["--accent-marigold", "--accent-sky", "--accent-mocha"].map((t) => (
                <div
                  key={t}
                  className="rounded-lg px-4 py-3 text-control transition-colors duration-state ease-state"
                  style={{
                    background: "var(--surface-secondary)",
                    border: "1px solid var(--glass-border)",
                    color: "var(--foreground)",
                  }}
                >
                  <span
                    className="mr-2 inline-block h-3 w-3 rounded-full align-middle"
                    style={{ background: `var(${t})` }}
                  />
                  {t}
                </div>
              ))}
            </div>
            <p className="mt-3 font-mono text-micro text-themed-dim">
              --duration-state 200ms · --ease-state ease
            </p>
          </Panel>
        </Section>

        <Section title="Type scale" note="Eleven roles. 700 at display sizes 40px and up; everything else is still capped at 590.">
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

        <Section title="Weights" note="The weight UTILITY scale is capped at 590, so font-bold and font-black cannot exceed it. 700 exists only inside the three display classes above, which carry their own size — that is what keeps the ceiling tied to 40px and up.">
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
