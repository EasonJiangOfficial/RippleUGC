import Link from "next/link";
import { Sparkles, Globe, Zap, Check } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";

/**
 * Public landing page for the UGC Portfolio Maker. No auth.
 *
 * The hero IS the `ui/EmptyState` display surface — headline, body copy on its
 * shield plate, one Klein primary with the lifted border. Marketing is one of
 * the three places the spec makes decoration legal ("display surfaces: the
 * near-black instrument panels — empty states, onboarding moments, marketing,
 * the footer bar"), so the poster moment belongs here rather than being
 * re-hand-rolled a third time.
 */
export default function PortfolioMakerLanding() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-20">
      <p className="mb-5 flex items-center gap-2 font-mono text-micro uppercase text-themed-muted">
        <Sparkles className="h-3.5 w-3.5 text-[var(--color-primary)]" />
        AI-built in minutes
      </p>

      <EmptyState
        title="Your UGC portfolio, built for you."
        description="Showcase your niches, handles, viral videos, metrics and brand work on a bespoke website at your own subdomain. No design skills, no login — just fill the form."
        action={{ label: "Build my portfolio", href: "/portfolio-maker/create" }}
      />

      <p className="mt-4 text-center text-body-sm text-themed-dim">
        Free <span className="font-mono tabular-nums">3</span>-day preview ·
        Keep it forever for a one-time{" "}
        <span className="font-mono tabular-nums">$50</span>
      </p>

      <div className="mt-16 grid gap-6 sm:grid-cols-3">
        <Feature
          icon={<Zap className="h-5 w-5" />}
          title="Generated for you"
          body="An AI designer builds a custom site from your brief: your vibe, your colors, your story."
        />
        <Feature
          icon={<Globe className="h-5 w-5" />}
          title="Your own subdomain"
          body="Goes live instantly at yourname.rippleugc.com. Connect a custom domain after you keep it."
        />
        <Feature
          icon={<Check className="h-5 w-5" />}
          title="Pay only if you love it"
          body="Preview free for 3 days. One $50 payment keeps it online permanently, no subscription."
        />
      </div>

      <div className="surface-card mt-16 p-8 text-center">
        <h2 className="text-heading-3 text-themed">Already started?</h2>
        <p className="mt-2 text-body-sm text-themed-muted">
          We emailed you a private link to manage your portfolio.
        </p>
        <Link
          href="/portfolio-maker/check-email"
          className="mt-4 inline-block text-body-sm font-medium text-[var(--link)] hover:underline"
        >
          Resend my link
        </Link>
      </div>
    </main>
  );
}

function Feature({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="surface-card p-6">
      <div className="inline-flex h-10 w-10 items-center justify-center border border-[var(--hairline)] bg-[var(--surface-secondary)] text-[var(--color-primary)]">
        {icon}
      </div>
      <h3 className="mt-4 text-heading-3 text-themed">{title}</h3>
      <p className="mt-1.5 text-body-sm text-themed-muted">{body}</p>
    </div>
  );
}
