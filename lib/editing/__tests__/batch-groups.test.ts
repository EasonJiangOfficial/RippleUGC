/**
 * The organiser's rules. Every assertion here is a rule the UI must not be able
 * to break by re-ordering clicks, drags or re-renders.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_CLIP_GROUPS,
  MAX_FILES_PER_GROUP,
  MAX_GROUP_BYTES,
  assignFile,
  canAddClipGroup,
  clipGroupBytes,
  clipGroupIsFull,
  clipGroupsBlocker,
  dropFile,
  newClipGroup,
  removeClipGroup,
  unassignedIds,
  type ClipGroup,
  type StagedFile,
} from "@/lib/editing/batch-groups";
import { MAX_EDIT_ASSETS_PER_POST } from "@/lib/editing/edit-assets";

function staged(id: string, sizeBytes = 1024): StagedFile {
  return {
    id,
    // The run needs a real File; the organiser only ever reads `id`/`sizeBytes`.
    file: new File(["x"], `${id}.mp4`, { type: "video/mp4" }),
    kind: "VIDEO",
    sizeBytes,
  };
}

const group = (id: string, fileIds: string[] = []): ClipGroup => ({ id, fileIds });

describe("caps are inherited, not invented", () => {
  it("takes the per-group file count from the per-post hand-off cap", () => {
    expect(MAX_FILES_PER_GROUP).toBe(MAX_EDIT_ASSETS_PER_POST);
  });
});

describe("assignFile — one file belongs to exactly one group", () => {
  it("removes the file from group 1 in the SAME operation that adds it to group 2", () => {
    const tray = [staged("a")];
    const groups = [group("video-1", ["a"]), group("video-2")];

    const next = assignFile(groups, tray, "a", "video-2");

    expect(next[0]!.fileIds).toEqual([]);
    expect(next[1]!.fileIds).toEqual(["a"]);
    // The property, stated directly: no id appears twice across the board.
    const all = next.flatMap((g) => g.fileIds);
    expect(new Set(all).size).toBe(all.length);
  });

  it("returns it to the pile when the target is null", () => {
    const tray = [staged("a")];
    const next = assignFile([group("video-1", ["a"])], tray, "a", null);
    expect(next[0]!.fileIds).toEqual([]);
    expect(unassignedIds(tray, next)).toEqual(["a"]);
  });

  it("is a NO-OP on a full target — the file stays where it was", () => {
    const filled = Array.from({ length: MAX_FILES_PER_GROUP }, (_, i) => `f${i}`);
    const tray = [...filled.map((id) => staged(id)), staged("a")];
    const groups = [group("video-1", ["a"]), group("video-2", filled)];

    const next = assignFile(groups, tray, "a", "video-2");

    expect(next).toBe(groups);
    expect(next[0]!.fileIds).toEqual(["a"]);
    expect(clipGroupIsFull(next[1]!)).toBe(true);
  });

  it("is a NO-OP when the target would bust the per-group byte cap", () => {
    const big = MAX_GROUP_BYTES - 10;
    const tray = [staged("big", big), staged("a", 100)];
    const groups = [group("video-1", ["a"]), group("video-2", ["big"])];

    const next = assignFile(groups, tray, "a", "video-2");

    expect(next).toBe(groups);
    expect(next[0]!.fileIds).toEqual(["a"]);
    expect(clipGroupBytes(next[1]!, tray)).toBe(big);
  });

  it("is a NO-OP on an unknown target id (a stale drag handler)", () => {
    const tray = [staged("a")];
    const groups = [group("video-1", ["a"])];
    expect(assignFile(groups, tray, "a", "video-99")).toBe(groups);
  });

  it("is a NO-OP on a file that is not in the tray", () => {
    const groups = [group("video-1")];
    expect(assignFile(groups, [], "ghost", "video-1")).toBe(groups);
  });

  it("does not append a duplicate when the file is already in the target", () => {
    const tray = [staged("a")];
    const groups = [group("video-1", ["a"])];
    expect(assignFile(groups, tray, "a", "video-1")).toBe(groups);
  });
});

describe("newClipGroup — ids are never re-issued", () => {
  it("derives from the HIGHEST id ever used, not from length", () => {
    let groups: readonly ClipGroup[] = [];
    groups = [...groups, newClipGroup(groups)]; // video-1
    groups = [...groups, newClipGroup(groups)]; // video-2
    groups = [...groups, newClipGroup(groups)]; // video-3
    expect(groups.map((g) => g.id)).toEqual(["video-1", "video-2", "video-3"]);

    groups = removeClipGroup(groups, "video-2");
    const fresh = newClipGroup(groups);

    // `length` would have said video-3, which is LIVE.
    expect(fresh.id).toBe("video-4");
    expect(groups.map((g) => g.id)).not.toContain(fresh.id);
  });

  it("stops offering new groups at the cap", () => {
    const full = Array.from({ length: MAX_CLIP_GROUPS }, (_, i) => group(`video-${i + 1}`));
    expect(canAddClipGroup(full)).toBe(false);
    expect(canAddClipGroup(full.slice(1))).toBe(true);
  });
});

describe("unassignedIds — derived, never stored", () => {
  it("is the tray minus every group, in tray order", () => {
    const tray = [staged("a"), staged("b"), staged("c"), staged("d")];
    const groups = [group("video-1", ["c"]), group("video-2", ["a"])];
    expect(unassignedIds(tray, groups)).toEqual(["b", "d"]);
  });

  it("survives a file leaving the tray while it sits in a group", () => {
    const tray = [staged("a"), staged("b")];
    const groups = [group("video-1", ["a", "b"])];
    // "b" was removed from the tray; the group is cleaned by dropFile.
    const next = dropFile(groups, "b");
    expect(next[0]!.fileIds).toEqual(["a"]);
    expect(unassignedIds([staged("a")], next)).toEqual([]);
  });
});

describe("removeClipGroup / dropFile", () => {
  it("returns a deleted group's files to the pile rather than discarding them", () => {
    const tray = [staged("a"), staged("b")];
    const groups = [group("video-1", ["a"]), group("video-2", ["b"])];
    const next = removeClipGroup(groups, "video-1");
    expect(next).toHaveLength(1);
    expect(unassignedIds(tray, next)).toEqual(["a"]);
  });

  it("returns the SAME array when nothing held the dropped file", () => {
    const groups = [group("video-1", ["a"])];
    expect(dropFile(groups, "zzz")).toBe(groups);
  });
});

describe("clipGroupsBlocker", () => {
  it("blocks on zero groups and on any empty group, and passes otherwise", () => {
    expect(clipGroupsBlocker([])).toMatch(/at least one video/i);
    expect(clipGroupsBlocker([group("video-1", ["a"]), group("video-2")])).toMatch(
      /at least one clip/i,
    );
    expect(clipGroupsBlocker([group("video-1", ["a"])])).toBeNull();
  });

  it("does NOT block on leftover unassigned files", () => {
    const tray = [staged("a"), staged("b")];
    const groups = [group("video-1", ["a"])];
    expect(unassignedIds(tray, groups)).toEqual(["b"]);
    expect(clipGroupsBlocker(groups)).toBeNull();
  });
});
