"use client";

/**
 * In-app creator portfolio editor (/dashboard/portfolio).
 *
 * Fetches the creator's editor payload (GET /api/portfolio/profile), lets them
 * edit the public basics (name, headline, bio) and the "Hide me from the
 * marketplace" opt-OUT, then saves via PUT. Name + hide always persist on
 * User; headline/bio/tags persist only when a Portfolio row exists.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { fmtCompact } from "@/components/leaderboard/shared";
import type { CreatorProfileEditorData } from "@/lib/marketplace/types";

type Status = "loading" | "ready" | "error";
type SaveMsg =
  | { type: "success"; text: string }
  | { type: "error"; text: string; reasons?: string[] }
  | null;

function splitList(s: string): string[] {
  return s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function sharePath(slug: string): string {
  return `/portfolio/${slug}`;
}

export function ProfileEditor() {
  const [status, setStatus] = useState<Status>("loading");
  const [data, setData] = useState<CreatorProfileEditorData | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<SaveMsg>(null);
  const [copied, setCopied] = useState(false);

  // Form fields.
  const [displayName, setDisplayName] = useState("");
  const [headline, setHeadline] = useState("");
  const [bio, setBio] = useState("");
  const [tagline, setTagline] = useState("");
  const [niches, setNiches] = useState("");
  const [tags, setTags] = useState("");
  const [hidden, setHidden] = useState(false);

  function hydrate(d: CreatorProfileEditorData) {
    setData(d);
    setDisplayName(d.settings.displayName);
    setHeadline(d.settings.headline ?? "");
    setBio(d.settings.bio ?? "");
    setTagline(d.settings.tagline ?? "");
    setNiches(d.settings.niches.join(", "));
    setTags(d.settings.tags.join(", "));
    setHidden(d.settings.hidden);
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/portfolio/profile");
        if (!res.ok) throw new Error(String(res.status));
        const d = (await res.json()) as CreatorProfileEditorData;
        if (active) {
          hydrate(d);
          setStatus("ready");
        }
      } catch {
        if (active) setStatus("error");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function copyShareLink(slug: string) {
    const url = `${window.location.origin}${sharePath(slug)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function save() {
    if (!data) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/portfolio/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hidden,
          // Keep the portfolio's existing listed state (the legacy enrich flag);
          // the editor no longer toggles it. Defaults to false when no portfolio.
          listed: data.settings.listed,
          tags: splitList(tags),
          headline: headline.trim() || null,
          // displayName has a min(1) schema rule; fall back to the existing
          // value so a creator whose name may be blank can still save hide.
          displayName: displayName.trim() || data.settings.displayName || "Creator",
          bio: bio.trim() || null,
          tagline: tagline.trim() || null,
          // niches has a min(1) schema rule; keep at least one so the save
          // never 400s on a creator who hasn't filled them in.
          niches: splitList(niches).length > 0 ? splitList(niches) : ["ugc"],
          curation: data.settings.curation,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMsg({
          type: "error",
          text: json?.error ?? "Could not save.",
          reasons: json?.reasons,
        });
        return;
      }
      hydrate(json as CreatorProfileEditorData);
      setMsg({ type: "success", text: "Portfolio saved." });
    } catch {
      setMsg({ type: "error", text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner />
      </div>
    );
  }
  if (status === "error" || !data) {
    return (
      <GlassCard className="p-6">
        <p className="text-themed">Couldn&apos;t load your portfolio. Please refresh.</p>
      </GlassCard>
    );
  }
  const preview = data.preview;

  return (
    <div className="space-y-6">
      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Basics</h2>
        <Field label="Display name">
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={80}
            placeholder="Your name"
          />
        </Field>
        <Field label="Headline" hint="One line shown on your card and portfolio hero.">
          <Input
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            maxLength={160}
            placeholder="e.g. Beauty & lifestyle UGC that converts"
          />
        </Field>
        <Field label="Bio">
          <textarea
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={1200}
            rows={4}
            placeholder="Tell brands what you make and who you make it for."
            className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-themed placeholder:text-themed/40 focus:border-white/20 focus:outline-none"
          />
        </Field>
        {data.hasPortfolio && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Niches" hint="Comma-separated. At least one.">
              <Input
                value={niches}
                onChange={(e) => setNiches(e.target.value)}
                placeholder="beauty, skincare, lifestyle"
              />
            </Field>
            <Field label="Search tags" hint="Comma-separated. Helps brands find you.">
              <Input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="ugc, grwm, founder-led"
              />
            </Field>
          </div>
        )}
      </GlassCard>

      {data.slug && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Share link</h2>
          <p className="text-sm text-themed/60">
            Copy this link to share your portfolio with brands.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="rounded-xl surface-secondary px-3 py-2 text-sm text-themed">
              {sharePath(data.slug)}
            </code>
            <Button
              type="button"
              variant="secondary"
              onClick={() => copyShareLink(data.slug!)}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </GlassCard>
      )}

      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Visibility</h2>
        <p className="text-sm text-themed/60">
          Your portfolio is shown in the public creator marketplace by default, so
          brands can discover you. Turn this on to hide yourself.
        </p>
        <Toggle
          checked={hidden}
          onChange={setHidden}
          label="Hide me from the marketplace"
          description="When on, you won't appear in the directory and your public portfolio page won't be visible."
        />
        {hidden ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
            <p className="text-sm text-amber-200/90">
              You&apos;re hidden. Your public portfolio
              {data.slug ? ` (${sharePath(data.slug)})` : ""} isn&apos;t visible
              and you won&apos;t show up in the directory.
            </p>
          </div>
        ) : (
          data.slug && (
            <Link
              href={sharePath(data.slug)}
              target="_blank"
              className="inline-block text-sm text-blue-400 hover:text-blue-300"
            >
              View your public portfolio
            </Link>
          )
        )}
      </GlassCard>

      {preview && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Live preview</h2>
          <p className="text-sm text-themed/60">
            Your stats and work are pulled live from your connected accounts.
            This is what brands see.
          </p>
          <div className="flex flex-wrap gap-6 pt-1">
            <PreviewStat label="Total views" value={fmtCompact(preview.totalViews)} />
            <PreviewStat
              label="UGC Deal views"
              value={fmtCompact(preview.campaignViews)}
            />
            <PreviewStat label="Videos" value={fmtCompact(preview.videoCount)} />
            <PreviewStat label="Followers" value={fmtCompact(preview.followers)} />
            <PreviewStat
              label="Engagement"
              value={formatEngagementRate(preview.engagementRate)}
            />
          </div>
        </GlassCard>
      )}

      <div className="flex items-center gap-4">
        <Button onClick={save} isLoading={saving} disabled={saving}>
          Save portfolio
        </Button>
        {msg?.type === "success" && (
          <span className="text-sm text-emerald-400">{msg.text}</span>
        )}
        {msg?.type === "error" && (
          <span className="text-sm text-red-400">{msg.text}</span>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-themed">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-themed/50">{hint}</span>}
    </label>
  );
}

function formatEngagementRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function PreviewStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xl tabular-nums text-themed">
        {value}
      </div>
      <div className="text-xs uppercase tracking-wide text-themed/50">{label}</div>
    </div>
  );
}
