import Link from "next/link";
import { Sparkles, Globe, Zap, Check } from "lucide-react";

/**
 * Public landing page for the UGC Portfolio Maker. No auth.
 */
export default function PortfolioMakerLanding() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-20">
      <div className="text-center">
        <div className="mx-auto mb-6 inline-flex items-center gap-2 rounded-full border border-[var(--input-border)] bg-[var(--surface)] px-4 py-1.5 text-sm font-medium text-[var(--glass-text-muted)]">
          <Sparkles className="h-4 w-4 text-[var(--color-primary)]" />
          AI-built in minutes
        </div>
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
          Your UGC portfolio,
          <br />
          <span className="text-[var(--color-primary)]">built for you.</span>
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-[var(--glass-text-muted)]">
          Showcase your niches, handles, viral videos, metrics, and brand work
          on a bespoke website at your own subdomain. No design skills, no
          login. Just fill the form.
        </p>
        <div className="mt-8 flex flex-col items-center gap-3">
          <Link
            href="/portfolio-maker/create"
            className="rounded-xl bg-[var(--color-primary)] px-8 py-3.5 text-base font-semibold text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)]"
          >
            Build my portfolio
          </Link>
          <p className="text-sm text-[var(--glass-text-dim)]">
            Included on every plan · Yours to keep, at no cost
          </p>
        </div>
      </div>

      <div className="mt-20 grid gap-6 sm:grid-cols-3">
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
          body="Included on every plan. Your portfolio stays online permanently, at no cost and with no subscription."
        />
      </div>

      <div className="mt-16 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-8 text-center">
        <h2 className="text-xl font-semibold">Already started?</h2>
        <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
          We emailed you a private link to manage your portfolio.
        </p>
        <Link
          href="/portfolio-maker/check-email"
          className="mt-4 inline-block text-sm font-medium text-[var(--color-primary)] hover:underline"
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
    <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
      <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--surface-secondary)] text-[var(--color-primary)]">
        {icon}
      </div>
      <h3 className="mt-4 font-semibold">{title}</h3>
      <p className="mt-1.5 text-sm text-[var(--glass-text-muted)]">{body}</p>
    </div>
  );
}
