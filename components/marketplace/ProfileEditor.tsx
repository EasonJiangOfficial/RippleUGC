"use client";

/**
 * In-app creator marketplace profile editor (/dashboard/profile).
 *
 * Fetches the creator's editor payload (GET /api/portfolio/profile), lets them
 * edit the public basics (name, headline, bio, tagline, niches, tags) and opt
 * into the public directory, then saves via PUT. Eligibility is server-
 * authoritative: the listing toggle attempts the opt-in and the server's 422
 * (with reasons) is surfaced inline, so the gate can never be bypassed from the
 * client. The live preview mirrors how the public profile resolves.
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
  const [listed, setListed] = useState(false);

  function hydrate(d: CreatorProfileEditorData) {
    setData(d);
    setDisplayName(d.settings.displayName);
    setHeadline(d.settings.headline ?? "");
    setBio(d.settings.bio ?? "");
    setTagline(d.settings.tagline ?? "");
    setNiches(d.settings.niches.join(", "));
    setTags(d.settings.tags.join(", "));
    setListed(d.settings.listed);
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
          listed,
          tags: splitList(tags),
          headline: headline.trim() || null,
          displayName: displayName.trim(),
          bio: bio.trim() || null,
          tagline: tagline.trim() || null,
          niches: splitList(niches),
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
        // Keep the toggle in sync with what the server accepted (still unlisted).
        if (res.status === 422) setListed(false);
        return;
      }
      hydrate(json as CreatorProfileEditorData);
      setMsg({ type: "success", text: "Profile saved." });
    } catch {
      setMsg({ type: "error", text: "Network error — please try again." });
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
  if (!data.hasPortfolio) {
    return (
      <GlassCard className="p-8 text-center">
        <h2 className="text-xl font-semibold text-themed">No portfolio yet</h2>
        <p className="mt-2 text-themed/70">
          Create your portfolio first — then you can list it on the creator
          marketplace.
        </p>
      </GlassCard>
    );
  }

  const elig = data.eligibility;
  const preview = data.preview;

  return (
    <div className="space-y-6">
      {/* Basics */}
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
            className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-themed placeholder:text-themed/40 focus:border-white/20 focus:outline-none"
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

      {/* Listing */}
      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Marketplace listing</h2>
        <Toggle
          checked={listed}
          onChange={setListed}
          label="List my profile in the public directory"
          description="Anyone can discover your profile at /marketplace and view your work."
        />
        {!elig.canList && elig.reasons.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
            <p className="text-sm font-medium text-amber-300">
              Before you can list, finish these:
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-amber-200/90">
              {elig.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )}
        {data.settings.listed && data.slug && (
          <Link
            href={`/creators/${data.slug}`}
            target="_blank"
            className="inline-block text-sm text-blue-400 hover:text-blue-300"
          >
            View your public profile →
          </Link>
        )}
      </GlassCard>

      {/* Live preview */}
      {preview && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Live preview</h2>
          <p className="text-sm text-themed/60">
            Your stats + work are pulled live from your connected accounts —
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
