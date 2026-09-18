"use client";

/**
 * Organization charging card — default rate plus a per-video override.
 *
 * Ripple does not pay these figures. They never enter EditorEarning. Hidden
 * when the editor holds no non-platform editor seat, so a freelance editor's
 * earnings page is unchanged.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface OrgEditorVideoRow {
  scheduledPostId: string;
  title: string;
  scheduledAt: string | null;
  creditsLabel: string;
  usdLabel: string;
  usesDefault: boolean;
}

interface OrgEditorCreatorRow {
  creatorUserId: string;
  creatorName: string;
  videosEdited: number;
  creditsLabel: string;
  usdLabel: string;
  videos: OrgEditorVideoRow[];
}

interface OrgEditorChargeOrgRow {
  brandId: string;
  orgName: string;
  creditsPerVideoLabel: string;
  usdPerVideoLabel: string;
  creators: OrgEditorCreatorRow[];
  totals: {
    videosEdited: number;
    creditsLabel: string;
    usdLabel: string;
  };
}

export function EditorOrgChargeCard({
  onBanner,
}: {
  onBanner: (message: string) => void;
}) {
  const t = useEditorT("earnings");
  const [orgs, setOrgs] = useState<OrgEditorChargeOrgRow[] | null>(null);
  const [savingBrandId, setSavingBrandId] = useState<string | null>(null);
  const [savingVideoId, setSavingVideoId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<
    Record<string, { credits: string; usd: string }>
  >({});
  const [videoDrafts, setVideoDrafts] = useState<
    Record<string, { credits: string; usd: string }>
  >({});
  const loadToken = useRef(0);
  useEffect(
    () => () => {
      loadToken.current += 1;
    },
    [],
  );

  const applyOrgs = useCallback((next: OrgEditorChargeOrgRow[]) => {
    setOrgs(next);
    setDrafts(
      Object.fromEntries(
        next.map((org) => [
          org.brandId,
          { credits: org.creditsPerVideoLabel, usd: org.usdPerVideoLabel },
        ]),
      ),
    );
    setVideoDrafts(
      Object.fromEntries(
        next.flatMap((org) =>
          org.creators.flatMap((creator) =>
            creator.videos.map((video) => [
              video.scheduledPostId,
              { credits: video.creditsLabel, usd: video.usdLabel },
            ]),
          ),
        ),
      ),
    );
  }, []);

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    const isStale = () => token !== loadToken.current;
    try {
      const res = await fetch("/api/editor/org-charge");
      const data = (await res.json().catch(() => ({}))) as {
        orgs?: OrgEditorChargeOrgRow[];
      };
      if (isStale()) return;
      if (!res.ok || !Array.isArray(data.orgs)) {
        setOrgs([]);
        return;
      }
      applyOrgs(data.orgs);
    } catch {
      if (isStale()) return;
      setOrgs([]);
    }
  }, [applyOrgs]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveDefault(brandId: string) {
    if (savingBrandId || savingVideoId) return;
    const draft = drafts[brandId];
    if (!draft) return;
    setSavingBrandId(brandId);
    try {
      const res = await fetch("/api/editor/org-charge", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandId,
          creditsPerVideo: draft.credits,
          usdPerVideo: draft.usd,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        orgs?: OrgEditorChargeOrgRow[];
      };
      if (!res.ok) {
        onBanner(`Error: ${data.error ?? t("orgCharge.error.saveFailed")}`);
        return;
      }
      onBanner(t("orgCharge.saved"));
      if (Array.isArray(data.orgs)) applyOrgs(data.orgs);
    } catch {
      onBanner(`Error: ${t("orgCharge.error.network")}`);
    } finally {
      setSavingBrandId(null);
    }
  }

  async function saveVideo(scheduledPostId: string, clear = false) {
    if (savingBrandId || savingVideoId) return;
    const draft = videoDrafts[scheduledPostId];
    if (!clear && !draft) return;
    setSavingVideoId(scheduledPostId);
    try {
      const res = await fetch("/api/editor/org-charge", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          clear
            ? { scheduledPostId, clear: true }
            : {
                scheduledPostId,
                creditsPerVideo: draft.credits,
                usdPerVideo: draft.usd,
              },
        ),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        orgs?: OrgEditorChargeOrgRow[];
      };
      if (!res.ok) {
        onBanner(`Error: ${data.error ?? t("orgCharge.error.saveFailed")}`);
        return;
      }
      onBanner(t("orgCharge.videoSaved"));
      if (Array.isArray(data.orgs)) applyOrgs(data.orgs);
    } catch {
      onBanner(`Error: ${t("orgCharge.error.network")}`);
    } finally {
      setSavingVideoId(null);
    }
  }

  if (!orgs || orgs.length === 0) return null;

  return (
    <div className="space-y-4" data-testid="editor-org-charge">
      {orgs.map((org) => {
        const draft = drafts[org.brandId] ?? {
          credits: org.creditsPerVideoLabel,
          usd: org.usdPerVideoLabel,
        };
        const saving = savingBrandId === org.brandId;
        return (
          <Card key={org.brandId} className="space-y-4 p-5">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-themed">
                {t("orgCharge.title")}
              </h2>
              <p className="text-sm text-themed-muted">{org.orgName}</p>
              <p className="text-xs text-themed-dim">{t("orgCharge.blurb")}</p>
            </div>

            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void saveDefault(org.brandId);
              }}
            >
              <h3 className="text-sm font-medium text-themed">
                {t("orgCharge.defaultTitle")}
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <div>
                  <label
                    htmlFor={`org-charge-credits-${org.brandId}`}
                    className="mb-1 block text-xs font-medium text-themed-muted"
                  >
                    {t("orgCharge.creditsPerVideo")}
                  </label>
                  <input
                    id={`org-charge-credits-${org.brandId}`}
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={draft.credits}
                    disabled={saving}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [org.brandId]: { ...draft, credits: e.target.value },
                      }))
                    }
                    className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 font-mono text-sm tabular-nums text-themed disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`org-charge-usd-${org.brandId}`}
                    className="mb-1 block text-xs font-medium text-themed-muted"
                  >
                    {t("orgCharge.usdPerVideo")}
                  </label>
                  <input
                    id={`org-charge-usd-${org.brandId}`}
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={draft.usd}
                    disabled={saving}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [org.brandId]: { ...draft, usd: e.target.value },
                      }))
                    }
                    className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 font-mono text-sm tabular-nums text-themed disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving && (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label={t("orgCharge.saving")}
                      size={14}
                    />
                  )}
                  {t("orgCharge.save")}
                </button>
              </div>
              <p className="text-xs text-themed-dim">{t("orgCharge.rateHint")}</p>
            </form>

            {org.creators.length === 0 ? (
              <p className="text-sm text-themed-dim">
                {t("orgCharge.emptyCreators")}
              </p>
            ) : (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-medium text-themed">
                    {t("orgCharge.perVideoTitle")}
                  </h3>
                  <p className="mt-1 text-xs text-themed-dim">
                    {t("orgCharge.perVideoHint")}
                  </p>
                </div>
                {org.creators.map((creator) => (
                  <div key={creator.creatorUserId} className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-medium text-themed">
                        {creator.creatorName}
                      </p>
                      <p className="font-mono text-xs tabular-nums text-themed-muted">
                        {creator.videosEdited} · {creator.creditsLabel} · $
                        {creator.usdLabel}
                      </p>
                    </div>
                    {creator.videos.length === 0 ? (
                      <p className="text-sm text-themed-dim">
                        {t("orgCharge.emptyCreators")}
                      </p>
                    ) : (
                      <ul className="space-y-3">
                        {creator.videos.map((video) => {
                          const vDraft = videoDrafts[video.scheduledPostId] ?? {
                            credits: video.creditsLabel,
                            usd: video.usdLabel,
                          };
                          const videoSaving =
                            savingVideoId === video.scheduledPostId;
                          return (
                            <li
                              key={video.scheduledPostId}
                              className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3"
                              data-testid={`org-charge-video-${video.scheduledPostId}`}
                            >
                              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                                <p className="text-sm text-themed">{video.title}</p>
                                <p className="text-xs text-themed-dim">
                                  {video.scheduledAt
                                    ? new Date(video.scheduledAt).toLocaleDateString()
                                    : ""}
                                  {" · "}
                                  {video.usesDefault
                                    ? t("orgCharge.usesDefault")
                                    : t("orgCharge.customRate")}
                                </p>
                              </div>
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] sm:items-end">
                                <div>
                                  <label
                                    htmlFor={`org-charge-video-credits-${video.scheduledPostId}`}
                                    className="mb-1 block text-xs font-medium text-themed-muted"
                                  >
                                    {t("orgCharge.creditsDue")}
                                  </label>
                                  <input
                                    id={`org-charge-video-credits-${video.scheduledPostId}`}
                                    type="text"
                                    inputMode="decimal"
                                    dir="ltr"
                                    value={vDraft.credits}
                                    disabled={videoSaving}
                                    onChange={(e) =>
                                      setVideoDrafts((prev) => ({
                                        ...prev,
                                        [video.scheduledPostId]: {
                                          ...vDraft,
                                          credits: e.target.value,
                                        },
                                      }))
                                    }
                                    className="h-10 w-full rounded-lg border border-themed bg-[var(--surface)] px-3 font-mono text-sm tabular-nums text-themed disabled:cursor-not-allowed disabled:opacity-50"
                                  />
                                </div>
                                <div>
                                  <label
                                    htmlFor={`org-charge-video-usd-${video.scheduledPostId}`}
                                    className="mb-1 block text-xs font-medium text-themed-muted"
                                  >
                                    {t("orgCharge.usdDue")}
                                  </label>
                                  <input
                                    id={`org-charge-video-usd-${video.scheduledPostId}`}
                                    type="text"
                                    inputMode="decimal"
                                    dir="ltr"
                                    value={vDraft.usd}
                                    disabled={videoSaving}
                                    onChange={(e) =>
                                      setVideoDrafts((prev) => ({
                                        ...prev,
                                        [video.scheduledPostId]: {
                                          ...vDraft,
                                          usd: e.target.value,
                                        },
                                      }))
                                    }
                                    className="h-10 w-full rounded-lg border border-themed bg-[var(--surface)] px-3 font-mono text-sm tabular-nums text-themed disabled:cursor-not-allowed disabled:opacity-50"
                                  />
                                </div>
                                <button
                                  type="button"
                                  disabled={videoSaving}
                                  onClick={() => void saveVideo(video.scheduledPostId)}
                                  className="inline-flex h-10 items-center rounded-lg glass-button-primary px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {t("orgCharge.saveVideo")}
                                </button>
                                <button
                                  type="button"
                                  disabled={videoSaving || video.usesDefault}
                                  onClick={() =>
                                    void saveVideo(video.scheduledPostId, true)
                                  }
                                  className="h-10 rounded-lg border border-themed px-3 text-sm font-medium text-themed-muted disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {t("orgCharge.useDefault")}
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ))}
                <p className="font-mono text-sm tabular-nums text-themed">
                  {t("orgCharge.totals")} · {org.totals.videosEdited} ·{" "}
                  {org.totals.creditsLabel} · ${org.totals.usdLabel}
                </p>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}
