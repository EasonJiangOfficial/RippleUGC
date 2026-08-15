"use client";

/**
 * In-app creator marketplace profile editor (/dashboard/profile).
 *
 * Fetches the creator's editor payload (GET /api/portfolio/profile), lets them
 * edit the public basics (name, headline, bio, tagline, niches, tags) and the
 * "Hide me from the marketplace" opt-OUT, then saves via PUT. Under the
 * all-creators marketplace every creator is shown by default; the only
 * visibility control is the hide toggle (User.marketplaceHidden) — there is no
 * opt-in / eligibility gate. The Hide toggle + live preview work even for a
 * creator WITHOUT a portfolio (the portfolio-only basics are then absent). The
 * live preview mirrors how the public profile resolves.
 *
 * Renders inside the authed dashboard shell, so it uses the app component kit
 * (GlassCard/Input/Toggle/Button) and theme-aware text.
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

export function ProfileEditor() {
  const [status, setStatus] = useState<Status>("loading");
  const [data, setData] = useState<CreatorProfileEditorData | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<SaveMsg>(null);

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
          // value so a portfolio-less creator (whose name may be blank) can
          // still save the hide flag.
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
      setMsg({ type: "success", text: "Profile saved." });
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
        <p className="text-themed">Couldn&apos;t load your profile. Please refresh.</p>
      </GlassCard>
    );
  }
  const preview = data.preview;

  return (
    <div className="space-y-6">
      {/* Basics — only meaningful when the creator has a portfolio to enrich. */}
      {data.hasPortfolio ? (
        <GlassCard className="space-y-4 p-6">
          <h2 className="text-lg font-semibold text-themed">Profile basics</h2>
          <Field label="Display name">
            <Input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={80}
              placeholder="Your name"
            />
          </Field>
          <Field label="Headline" hint="One line shown on your card + profile hero.">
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
              /* `glass-input` — the SAME class the shared <Input> puts on every
                 sibling field of this form. The hand-rolled
                 `border-white/10 bg-white/5 focus:border-white/20` it replaces
                 resolved white-on-white on the #FFFFFF glass-panel: the field
                 had no fill, no border and no focus feedback (measured 1.00:1
                 for both fill and border), so a creator could not see that the
                 control was there. Only this one control was hand-rolled. */
              className="glass-input w-full px-4 py-3 text-sm"
            />
          </Field>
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
        </GlassCard>
      ) : (
        <GlassCard className="space-y-2 p-6">
          <h2 className="text-lg font-semibold text-themed">Profile basics</h2>
          <p className="text-sm text-themed/70">
            You don&apos;t have a portfolio yet: your marketplace profile is
            built automatically from your connected accounts (stats + top work
            below). Create a portfolio to add a custom headline, bio, and curated
            picks.
          </p>
        </GlassCard>
      )}

      {/* Visibility — the opt-OUT. Every creator is shown by default. */}
      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">
          Marketplace visibility
        </h2>
        <p className="text-sm text-themed/60">
          Your profile is shown in the public creator marketplace by default, so
          brands can discover you. Turn this on to hide yourself.
        </p>
        <Toggle
          checked={hidden}
          onChange={setHidden}
          label="Hide me from the marketplace"
          description="When on, you won't appear in the directory and your public profile page won't be visible."
        />
        {hidden ? (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-4">
            <p className="text-sm text-[color-mix(in_srgb,var(--color-warning)_90%,transparent)]">
              You&apos;re hidden. Your public profile
              {data.slug ? ` (/creators/${data.slug})` : ""} isn&apos;t visible
              and you won&apos;t show up in the directory.
            </p>
          </div>
        ) : (
          data.slug && (
            <Link
              href={`/creators/${data.slug}`}
              target="_blank"
              className="inline-block text-sm text-[var(--color-primary)] hover:text-[var(--color-primary-hover)]"
            >
              View your public profile →
            </Link>
          )
        )}
      </GlassCard>

      {/* Live preview */}
      {preview && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Live preview</h2>
          <p className="text-sm text-themed/60">
            Your stats + work are pulled live from your connected accounts:
            this is what brands see.
          </p>
          <div className="flex flex-wrap gap-6 pt-1">
            <PreviewStat label="Total views" value={preview.totalViews} />
            <PreviewStat label="Videos" value={preview.videoCount} />
            <PreviewStat label="Followers" value={preview.followers} />
            <PreviewStat label="Featured works" value={preview.topVideos.length} />
          </div>
        </GlassCard>
      )}

      {/* Save bar */}
      <div className="flex items-center gap-4">
        <Button onClick={save} isLoading={saving} disabled={saving}>
          Save profile
        </Button>
        {msg?.type === "success" && (
          <span className="text-sm text-[var(--color-success)]">{msg.text}</span>
        )}
        {msg?.type === "error" && (
          <span className="text-sm text-[var(--color-danger)]">{msg.text}</span>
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

function PreviewStat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="font-mono text-2xl tabular-nums text-themed">
        {fmtCompact(value)}
      </div>
      <div className="text-xs uppercase tracking-wide text-themed/50">{label}</div>
    </div>
  );
}
