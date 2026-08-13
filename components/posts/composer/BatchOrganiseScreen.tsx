"use client";

/**
 * BatchOrganiseScreen — SCREEN ②, AND THE ONE THE OWNER ASKED FOR BY NAME.
 *
 * Owner, 2026-08-12, verbatim: *"theres a organzing tool that assigns clips to
 * certain videos so the editors know what clips to use for the video … I was on
 * the bulk plan vid option, thats where the organizer should be, the single plan
 * vid should obviouslly just get materials for that one video"*.
 *
 * So: BULK ONLY. The single-post flow collects material for its one video and
 * has nothing to organise; putting this there would be a grouping UI with one
 * possible group.
 *
 * ═══ THE THREE RULES THIS SCREEN RENDERS ══════════════════════════════════
 *   ① ONE MATERIAL, ONE VIDEO. Enforced in `lib/planner/material-groups.ts`,
 *      not here — {@link assignMaterial} removes before it adds, so no sequence
 *      of clicks or drags can file a clip under two videos. This component only
 *      calls it.
 *   ② BUILT AS YOU GO. No "how many videos?" question, no auto-grouping guess.
 *      Everything starts in the pile, "+ New video" makes an empty one, and the
 *      pile empties as material is sorted — which is what the owner described.
 *   ③ THE PILE IS DERIVED. There is no "unassigned" list in state; it is the
 *      tray minus the board, recomputed every render.
 *
 * ═══ TWO WAYS TO MOVE A FILE, AND THE SELECT IS THE PRIMARY ONE ═══════════
 * Drag-and-drop is what the owner pictured and it is wired (native HTML5, no
 * library). But `dragstart` does not exist on touch, so at 390px a
 * drag-only organiser is an organiser that cannot be used. Every row therefore
 * carries a `<select>` naming its video, which is also the keyboard and screen
 * reader path. Both call the same one function — a second assignment path with
 * its own logic is how the two rules above get broken on one of them.
 */
import { useState } from "react";
import { Film, Image as ImageIcon, Music, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/Button";
import type { IngredientKind } from "@/lib/editor/ingredients";
import {
  MAX_MATERIAL_PER_VIDEO,
  MAX_MATERIAL_VIDEOS,
  materialVideoIsFull,
  unassignedPaths,
  type MaterialVideo,
  type StagedMaterial,
} from "@/lib/planner/material-groups";

const KIND_ICON: Record<IngredientKind, typeof ImageIcon> = {
  IMAGE: ImageIcon,
  VIDEO: Film,
  AUDIO: Music,
};

/** The pile's own drop target id. Not a video, and deliberately not `null` on
 *  the wire — `dataTransfer` only carries strings. */
const PILE = "__unassigned__";

export interface BatchOrganiseScreenProps {
  readonly material: readonly StagedMaterial[];
  readonly videos: readonly MaterialVideo[];
  /** `null` sends it back to the pile. */
  readonly onAssign: (storagePath: string, videoId: string | null) => void;
  readonly onNewVideo: () => void;
  readonly onRemoveVideo: (videoId: string) => void;
  readonly onBack: () => void;
  readonly onNext: () => void;
}

export function BatchOrganiseScreen({
  material,
  videos,
  onAssign,
  onNewVideo,
  onRemoveVideo,
  onBack,
  onNext,
}: BatchOrganiseScreenProps) {
  /** The card the pointer is currently over, so the drop target is visible. */
  const [dragOver, setDragOver] = useState<string | null>(null);

  const byPath = new Map(material.map((m) => [m.storagePath, m]));
  const unassigned = unassignedPaths(material, videos);
  const emptyVideos = videos.filter((v) => v.materialPaths.length === 0);
  /**
   * WHY AN EMPTY VIDEO BLOCKS AND LEFTOVER MATERIAL ONLY WARNS.
   *
   * An empty video is a request the server refuses (`AUTO_EDIT_WITHOUT_MATERIAL`)
   * — letting the creator press the button would spend their time and refuse
   * the whole batch. Leftover material is a legitimate choice: they shot more
   * than they are using today. It is stated, not blocked.
   */
  const blocked =
    videos.length === 0 ? "Add at least one video." : emptyVideos.length > 0
      ? `${emptyVideos.length} video${
          emptyVideos.length === 1 ? " has" : "s have"
        } no material yet. Every video needs at least one file.`
      : null;

  const drop = (videoId: string | null) => (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    const path = e.dataTransfer.getData("text/plain");
    if (path) onAssign(path, videoId);
  };
  const allowDrop = (key: string) => (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(key);
  };

  const row = (path: string, inVideo: string | null) => {
    const m = byPath.get(path);
    if (!m) return null;
    const Icon = KIND_ICON[m.kind] ?? Film;
    return (
      <li
        key={path}
        draggable
        onDragStart={(e) => e.dataTransfer.setData("text/plain", path)}
        className="flex items-center gap-2 px-3 py-2"
      >
        <Icon
          className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]"
          aria-hidden
        />
        {/* `min-w-0` + `truncate` is what keeps a 90-character filename from
            pushing the select off the card at 390px. */}
        <span className="min-w-0 flex-1 truncate text-control text-themed">
          {m.filename}
        </span>
        <select
          value={inVideo ?? ""}
          onChange={(e) => onAssign(path, e.target.value || null)}
          aria-label={`Which video ${m.filename} belongs to`}
          data-testid={`batch-assign-${path}`}
          className="max-w-[9rem] shrink-0 rounded-lg border border-themed bg-transparent px-2 py-1 text-control text-themed"
        >
          <option value="">Unassigned</option>
          {videos.map((v, i) => (
            <option
              key={v.id}
              value={v.id}
              // A full video is still listed, so its name does not vanish
              // mid-task, but it cannot be chosen.
              disabled={v.id !== inVideo && materialVideoIsFull(v)}
            >
              Video {i + 1}
            </option>
          ))}
        </select>
      </li>
    );
  };

  return (
    <div className="space-y-5" data-testid="batch-organise">
      <div>
        <h2 className="text-base font-semibold text-themed">
          Sort your material into videos
        </h2>
        <p className="mt-1 text-sm text-themed-muted">
          Make a video, then put the clips, photos and sound that belong in it.
          The editors cut each video from exactly what you assign to it.
        </p>
      </div>

      {/* ── THE PILE ─────────────────────────────────────────────────────
          First, and it is the thing that empties. A creator who has sorted
          everything sees it collapse to its done state, which is the whole
          progress indicator this screen needs. */}
      <div
        data-testid="batch-unassigned"
        onDragOver={allowDrop(PILE)}
        onDragLeave={() => setDragOver(null)}
        onDrop={drop(null)}
        className={`rounded-xl border p-3 transition-colors ${
          dragOver === PILE
            ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)]"
            : "border-themed"
        }`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium text-themed">Unassigned</span>
          <span className="text-mono-data text-themed-dim">
            {unassigned.length} of {material.length}
          </span>
        </div>
        {unassigned.length === 0 ? (
          <p className="mt-2 text-control text-themed-muted">
            Everything is sorted.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--hairline)] rounded-lg border border-themed">
            {unassigned.map((p) => row(p, null))}
          </ul>
        )}
      </div>

      {/* ── THE VIDEOS ─────────────────────────────────────────────────── */}
      {videos.length === 0 ? (
        <p
          data-testid="batch-organise-empty"
          className="rounded-xl border border-dashed border-themed px-4 py-8 text-center text-control text-themed-muted"
        >
          No videos yet. Add one, then drag material into it (or pick it from
          the menu on each file).
        </p>
      ) : (
        <ul className="space-y-3">
          {videos.map((video, i) => (
            <li
              key={video.id}
              data-testid={`batch-video-${video.id}`}
              onDragOver={allowDrop(video.id)}
              onDragLeave={() => setDragOver(null)}
              onDrop={drop(video.id)}
              className={`rounded-xl border p-3 transition-colors ${
                dragOver === video.id
                  ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)]"
                  : "border-themed"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-themed">
                  Video {i + 1}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-mono-data text-themed-dim">
                    {video.materialPaths.length}/{MAX_MATERIAL_PER_VIDEO}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveVideo(video.id)}
                    aria-label={`Delete video ${i + 1}`}
                    className="rounded-md p-1 text-themed-dim transition-colors hover:text-[var(--color-danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>
              {video.materialPaths.length === 0 ? (
                <p className="mt-2 text-control text-themed-muted">
                  Nothing in this one yet.
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-[var(--hairline)] rounded-lg border border-themed">
                  {video.materialPaths.map((p) => row(p, video.id))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* ⛳ BUILT AS YOU GO — no count is ever asked for up front. */}
      <Button
        variant="secondary"
        onClick={onNewVideo}
        disabled={videos.length >= MAX_MATERIAL_VIDEOS}
        data-testid="batch-organise-new-video"
      >
        <Plus className="mr-1.5 h-4 w-4" aria-hidden />
        New video
      </Button>
      {videos.length >= MAX_MATERIAL_VIDEOS && (
        <p className="text-control text-themed-dim">
          One batch sends at most {MAX_MATERIAL_VIDEOS} videos to the editors.
        </p>
      )}

      {unassigned.length > 0 && videos.length > 0 && (
        <p
          data-testid="batch-organise-leftover"
          className="text-control text-themed-muted"
        >
          {unassigned.length} file{unassigned.length === 1 ? "" : "s"} still
          unassigned. Anything left here is not sent to the editors.
        </p>
      )}
      {blocked && (
        <p
          data-testid="batch-organise-blocked"
          className="text-control text-themed-muted"
        >
          {blocked}
        </p>
      )}

      <div className="flex items-center justify-between gap-3">
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onNext} disabled={blocked !== null} data-batch-organised="">
          Continue with {videos.length} video{videos.length === 1 ? "" : "s"}
        </Button>
      </div>
    </div>
  );
}
