"use client";

/**
 * Editor/admin surface for changing a creator's Google Drive watch-folder
 * DESTINATIONS. Backed by GET/PATCH /api/editor/creators/[creatorId]/drive-watch
 * — the route enforces assignment/admin authz + all the folder invariants
 * (charset, blank-name, READY≠main/raw, Drive verification). Editors type raw
 * Drive folder ids (their session has no creator OAuth creds, so there is no
 * Drive picker here); a typo is caught server-side against the creator's stored
 * credentials.
 *
 * V2.1 (Signal · Grid · Klein): a flat `surface-card` panel, radius 0, hairline
 * sub-frames per campaign, and the auto-import state rendered as a TYPOGRAPHIC
 * status — a 7px square dot plus a micro-caps mono label in the status token,
 * never a filled pill. Drive folder ids are identifiers, so the fields keep the
 * mono data voice via `ui/Input`'s own styling.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { FolderInput, HardDrive } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";

interface DriveWatchConfig {
  campaignId: string;
  campaignName: string;
  folderId: string;
  folderName: string;
  rawFolderId: string | null;
  rawFolderName: string | null;
  readyFolderId: string | null;
  readyFolderName: string | null;
  isActive: boolean;
  driveConnected: boolean;
}

type Draft = {
  folderId: string;
  folderName: string;
  readyFolderId: string;
  readyFolderName: string;
  rawFolderId: string;
  rawFolderName: string;
};

function toDraft(c: DriveWatchConfig): Draft {
  return {
    folderId: c.folderId ?? "",
    folderName: c.folderName ?? "",
    readyFolderId: c.readyFolderId ?? "",
    readyFolderName: c.readyFolderName ?? "",
    rawFolderId: c.rawFolderId ?? "",
    rawFolderName: c.rawFolderName ?? "",
  };
}

/**
 * Build the minimal PATCH body of CHANGED fields only. `folderId`/`folderName`
 * are the required main folder — an empty value is treated as "no change" (they
 * cannot be cleared). The ULTRA ids/names are clearable: an emptied field sends
 * `null`.
 */
function buildPatch(
  campaignId: string,
  original: DriveWatchConfig,
  draft: Draft,
): Record<string, string | null> {
  const patch: Record<string, string | null> = { campaignId };

  const mainId = draft.folderId.trim();
  if (mainId && mainId !== original.folderId) patch.folderId = mainId;
  const mainName = draft.folderName.trim();
  if (mainName && mainName !== (original.folderName ?? "")) patch.folderName = mainName;

  const clearable: [keyof Draft, keyof DriveWatchConfig][] = [
    ["readyFolderId", "readyFolderId"],
    ["readyFolderName", "readyFolderName"],
    ["rawFolderId", "rawFolderId"],
    ["rawFolderName", "rawFolderName"],
  ];
  for (const [draftKey, origKey] of clearable) {
    const next = draft[draftKey].trim();
    const prev = (original[origKey] as string | null) ?? "";
    if (next !== prev) patch[draftKey] = next ? next : null;
  }
  return patch;
}

function errorMessage(body: unknown): string {
  if (body && typeof body === "object") {
    const b = body as {
      error?: string;
      fieldErrors?: Record<string, { message?: string }>;
    };
    const fieldMsg = b.fieldErrors
      ? Object.values(b.fieldErrors)
          .map((f) => f?.message)
          .filter(Boolean)
          .join(" ")
      : "";
    return fieldMsg || b.error || "Could not save Drive folders";
  }
  return "Could not save Drive folders";
}

export function DriveFoldersCard({ creatorId }: { creatorId: string }) {
  const toast = useToast();
  const [configs, setConfigs] = useState<DriveWatchConfig[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/editor/creators/${creatorId}/drive-watch`);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as { configs: DriveWatchConfig[] };
      setConfigs(json.configs);
      setDrafts(
        Object.fromEntries(json.configs.map((c) => [c.campaignId, toDraft(c)])),
      );
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const setField = useCallback(
    (campaignId: string, key: keyof Draft, value: string) => {
      setDrafts((prev) => ({
        ...prev,
        [campaignId]: { ...prev[campaignId], [key]: value },
      }));
    },
    [],
  );

  const dirtyById = useMemo(() => {
    const map: Record<string, boolean> = {};
    if (!configs) return map;
    for (const c of configs) {
      const patch = buildPatch(c.campaignId, c, drafts[c.campaignId] ?? toDraft(c));
      map[c.campaignId] = Object.keys(patch).length > 1; // more than campaignId
    }
    return map;
  }, [configs, drafts]);

  const save = useCallback(
    async (config: DriveWatchConfig) => {
      const draft = drafts[config.campaignId];
      if (!draft) return;
      const patch = buildPatch(config.campaignId, config, draft);
      if (Object.keys(patch).length <= 1) return; // nothing changed

      setSavingId(config.campaignId);
      try {
        const res = await fetch(`/api/editor/creators/${creatorId}/drive-watch`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          toast.error(errorMessage(body));
          return;
        }
        const updated = body as DriveWatchConfig & { driveValidationWarning?: string };
        setConfigs((prev) =>
          (prev ?? []).map((c) =>
            c.campaignId === config.campaignId ? { ...c, ...updated } : c,
          ),
        );
        setDrafts((prev) => ({
          ...prev,
          [config.campaignId]: toDraft({ ...config, ...updated }),
        }));
        if (updated.driveValidationWarning) {
          toast.warning(updated.driveValidationWarning);
        } else {
          toast.success("Drive folders updated");
        }
      } catch {
        toast.error("Could not save Drive folders");
      } finally {
        setSavingId(null);
      }
    },
    [creatorId, drafts, toast],
  );

  if (loadError) {
    return (
      <div className="surface-card p-6 shadow-[inset_2px_0_0_var(--color-danger)]">
        <p className="text-body-sm text-[var(--color-danger)]">{loadError}</p>
      </div>
    );
  }

  if (configs === null) {
    return (
      <div className="surface-card flex items-center justify-center p-6 py-10">
        <RippleLoader variant="inline" hideLabel label="Loading Drive folders" size={28} />
      </div>
    );
  }

  return (
    <section className="surface-card space-y-5 p-6">
      <div className="flex items-center gap-2">
        <HardDrive size={18} className="text-themed-muted" aria-hidden="true" />
        <h2 className="text-heading-3 text-themed">Drive folders</h2>
      </div>
      <p className="max-w-2xl text-body-sm text-themed-muted">
        Change which Google Drive folders the auto-poster watches for this
        creator. The READY folder is the one videos are imported from; the RAW
        folder is never imported.
      </p>

      {configs.length === 0 ? (
        <p className="text-body-sm text-themed-muted">
          This creator has no Drive-watched campaigns yet.
        </p>
      ) : (
        <div className="space-y-6">
          {configs.map((c) => {
            const draft = drafts[c.campaignId] ?? toDraft(c);
            return (
              <div
                key={c.campaignId}
                className="border border-[var(--hairline)] p-4"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-body-sm font-medium text-themed">
                      {c.campaignName}
                    </p>
                    {/* Typographic status: a square dot + micro mono label, in
                        --color-success / --color-warning / --glass-text-dim.
                        Recomputed against the V2.2 neutral ground: Day 5.54:1 /
                        5.68:1 / 5.32:1, Night 10.11:1 / 11.33:1 / 5.85:1 — all
                        clear 4.5:1. (The previous note quoted #818BA6 for the
                        faint step, which stopped being a token when Night
                        warmed to #948A7A; __tests__/design/palette-contrast.test.ts
                        owns these numbers now, this is a pointer, not a copy.) */}
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-micro uppercase">
                      <span
                        className={
                          c.isActive
                            ? "inline-flex items-center gap-1.5 text-[var(--color-success)]"
                            : "inline-flex items-center gap-1.5 text-themed-dim"
                        }
                      >
                        <span
                          aria-hidden="true"
                          className="h-[7px] w-[7px] shrink-0 bg-current"
                        />
                        {c.isActive ? "Auto-import active" : "Auto-import paused"}
                      </span>
                      {!c.driveConnected && (
                        <span className="inline-flex items-center gap-1.5 text-[var(--color-warning)]">
                          <span
                            aria-hidden="true"
                            className="h-[7px] w-[7px] shrink-0 bg-current"
                          />
                          Drive not connected — saves unverified
                        </span>
                      )}
                    </p>
                  </div>
                  <FolderInput size={16} className="shrink-0 text-themed-muted" aria-hidden="true" />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label="Main folder ID"
                    value={draft.folderId}
                    onChange={(e) => setField(c.campaignId, "folderId", e.target.value)}
                  />
                  <Input
                    label="Main folder name"
                    value={draft.folderName}
                    onChange={(e) => setField(c.campaignId, "folderName", e.target.value)}
                  />
                  <Input
                    label="READY folder ID (import source)"
                    value={draft.readyFolderId}
                    onChange={(e) => setField(c.campaignId, "readyFolderId", e.target.value)}
                  />
                  <Input
                    label="READY folder name"
                    value={draft.readyFolderName}
                    onChange={(e) => setField(c.campaignId, "readyFolderName", e.target.value)}
                  />
                  <Input
                    label="RAW folder ID (never imported)"
                    value={draft.rawFolderId}
                    onChange={(e) => setField(c.campaignId, "rawFolderId", e.target.value)}
                  />
                  <Input
                    label="RAW folder name"
                    value={draft.rawFolderName}
                    onChange={(e) => setField(c.campaignId, "rawFolderName", e.target.value)}
                  />
                </div>

                <div className="mt-4 flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => void save(c)}
                    isLoading={savingId === c.campaignId}
                    disabled={!dirtyById[c.campaignId]}
                  >
                    Save folders
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
