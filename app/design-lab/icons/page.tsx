"use client"

import {
  BarChart3,
  Building2,
  CalendarClock,
  DollarSign,
  Film,
  Pencil,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Users,
  Video,
  Wallet,
} from "lucide-react"
import type { ComponentType, SVGProps } from "react"

import { MeaningIcon } from "@/components/ui/MeaningIcon"
import {
  ICON_MEANINGS,
  ICON_MEANING_SCOPE,
  type IconMeaning,
} from "@/lib/design/icon-meaning"

/**
 * Icon-identity review surface. Nothing links here.
 *
 * Every swatch below renders the REAL shipped `MeaningIcon` against the REAL
 * tokens, so this page cannot drift from what the product shows. Open it in
 * both themes; the whole point of the map is that it survives the flip.
 *
 * The "stays grey" row at the bottom is not filler. Colouring every icon is
 * the same as colouring none, and the quiet half of the system is the half
 * that makes the loud half mean something.
 */
const EXAMPLES: Record<IconMeaning, ComponentType<SVGProps<SVGSVGElement>>[]> = {
  money: [DollarSign, Wallet],
  schedule: [CalendarClock],
  people: [Users],
  content: [Video, Film],
  performance: [TrendingUp, BarChart3],
  idea: [Sparkles],
  brand: [Building2],
}

/** A real compact stat card, at the density the product actually ships. */
function StatCard({
  meaning,
  icon,
  label,
  value,
}: {
  meaning: IconMeaning
  icon: ComponentType<SVGProps<SVGSVGElement>>
  label: string
  value: string
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-3">
      <MeaningIcon meaning={meaning} icon={icon} tile />
      <div className="min-w-0">
        <p className="truncate text-xs text-[var(--text-muted)]">{label}</p>
        <p className="text-sm font-semibold text-[var(--text-primary)]">{value}</p>
      </div>
    </div>
  )
}

export default function IconIdentityPage() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            Icon identity
          </h1>
          <p className="text-sm text-[var(--text-body)]">
            One colour per meaning, applied everywhere, never rotated for
            variety. Seven meanings. Everything else stays grey.
          </p>
        </header>

        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            The map
          </h2>
          <div className="overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {ICON_MEANINGS.map((meaning) => (
              <div
                key={meaning}
                className="flex items-center gap-4 border-b border-[var(--hairline)] px-3 py-2.5 last:border-b-0"
              >
                <div className="flex w-32 shrink-0 items-center gap-2">
                  {EXAMPLES[meaning].map((Icon, i) => (
                    <MeaningIcon key={i} meaning={meaning} icon={Icon} tile />
                  ))}
                </div>
                <div className="flex w-28 shrink-0 items-center gap-2">
                  {EXAMPLES[meaning].map((Icon, i) => (
                    <MeaningIcon key={i} meaning={meaning} icon={Icon} size={18} />
                  ))}
                </div>
                <p className="w-24 shrink-0 text-sm font-semibold text-[var(--text-primary)]">
                  {meaning}
                </p>
                <p className="min-w-0 text-xs text-[var(--text-muted)]">
                  {ICON_MEANING_SCOPE[meaning]}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            In place, at real density
          </h2>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <StatCard meaning="money" icon={DollarSign} label="Total payout" value="$4,820" />
            <StatCard meaning="performance" icon={TrendingUp} label="Views" value="1.2M" />
            <StatCard meaning="schedule" icon={CalendarClock} label="Scheduled" value="14" />
            <StatCard meaning="people" icon={Users} label="Creators" value="38" />
            <StatCard meaning="content" icon={Video} label="Clips" value="212" />
            <StatCard meaning="idea" icon={Sparkles} label="Inspiration" value="47" />
            <StatCard meaning="brand" icon={Building2} label="UGC Deals" value="6" />
            <StatCard meaning="money" icon={Wallet} label="Balance" value="$1,140" />
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            Money green is not success green
          </h2>
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-3">
            <div className="flex items-center gap-2">
              <MeaningIcon meaning="money" icon={DollarSign} tile />
              <span className="text-sm text-[var(--text-body)]">money — emerald, a SUBJECT</span>
            </div>
            <span
              className="inline-flex items-center rounded px-2 py-0.5 text-xs font-medium"
              style={{
                color: "var(--color-success)",
                backgroundColor: "color-mix(in srgb, var(--color-success) 15%, transparent)",
              }}
            >
              Paid
            </span>
            <span className="text-sm text-[var(--text-body)]">
              success — forest, a STATE, always a badge
            </span>
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            Deliberately still grey — actions and chrome
          </h2>
          <div className="flex items-center gap-4 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-3 text-[var(--text-muted)]">
            {[Pencil, Trash2, Search].map((Icon, i) => (
              <Icon key={i} width={16} height={16} aria-hidden="true" />
            ))}
            <p className="text-xs">
              Toolbar verbs are ACTIONS. Colouring every icon is the same as
              colouring none.
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}
