# Admin dashboard redesign — "Clean editorial / mono"

Owner-chosen direction (replaces the AI-slop look: gradient fills, glassmorphism,
the blue→cyan→purple→emerald candy palette, hero-metric cards).

## The system
- **Type**: sans for labels/body; **monospace** (`font-mono`, tabular-nums) for ALL
  numbers/metrics — reads like a printed data sheet. Section titles use the
  existing display font where a heading wants weight.
- **Palette**: tight neutral (theme `--surface` / `--foreground` / `text-themed*`
  / `border-themed`) + status colors (red/amber/green) used ONLY for meaning,
  never decoration. No per-card accent, no gradients.
- **Surfaces**: FLAT bordered cards — `rounded-xl border border-themed
  bg-[var(--surface)]`. No `GlassCard`, no `backdrop-blur`, no `bg-gradient-*`.
- **Layout**: generous whitespace; tabular data in real tables/rows, not card grids.

## Done (foundation — propagates to every tab)
- `AdminUI.StatCard` → flat bordered, mono uppercase label, large mono tabular
  numeral, status-only icon tint. (Every tab's metric row inherits this.)
- `AdminUI.chartTooltipStyle` → solid surface + 1px border, no glass blur.
- `AdminNav` + `AdminPrimitives` were already clean (single accent, theme tokens).

## Rollout TODO (per tab — mechanical against the system above)
Replace `GlassCard`/`surface-card` glass with the flat bordered card; strip
`bg-gradient-*` / `from-{blue,violet,cyan,...}` fills; mono the numerals; tables
for lists. Files with the slop (grep `bg-gradient|backdrop-blur|from-(violet|cyan|fuchsia)`):
`AdminStatsTab`, `AdminSystemHealthTab`, `AdminCostsTab`, `AdminManageTab`,
`AdminDebugTab`, `AdminSettingsTab`, `AdminBrandBillingTab`, `CreateOrgCard`,
`portfolio-builder/SettingsSection`, + `app/admin/layout.tsx` chrome.

NOTE: the admin is auth-gated (adminRole=ADMIN) so it can't be screenshotted
without an admin session — verify each tab on the deployed admin after rollout.
