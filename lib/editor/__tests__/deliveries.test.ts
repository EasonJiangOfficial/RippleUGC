import { describe, it, expect } from "vitest";
import {
  groupIntoDeliveryFolders,
  deliveryFolderLabel,
  SINGLES_FOLDER_KEY,
  type GroupableDeliveryRequest,
} from "@/lib/editor/deliveries";

function row(
  id: string,
  batchGroupId: string | null,
  createdAt: string,
): GroupableDeliveryRequest {
  return { id, batchGroupId, createdAt };
}

describe("groupIntoDeliveryFolders", () => {
  it("buckets every null-batchGroupId row into one Singles folder", () => {
    const rows = [
      row("a", null, "2026-08-10T00:00:00Z"),
      row("b", null, "2026-08-11T00:00:00Z"),
      row("c", "batch-1", "2026-08-09T00:00:00Z"),
    ];
    const folders = groupIntoDeliveryFolders(rows);
    expect(folders).toHaveLength(2);
    const singles = folders.find((f) => f.key === SINGLES_FOLDER_KEY)!;
    expect(singles.kind).toBe("singles");
    expect(singles.items.map((r) => r.id)).toEqual(["b", "a"]); // newest first
    const batch = folders.find((f) => f.key === "batch-1")!;
    expect(batch.kind).toBe("batch");
    expect(batch.items.map((r) => r.id)).toEqual(["c"]);
  });

  it("groups same-batchGroupId rows into one folder, newest item first", () => {
    const rows = [
      row("x", "batch-2", "2026-08-01T00:00:00Z"),
      row("y", "batch-2", "2026-08-03T00:00:00Z"),
      row("z", "batch-2", "2026-08-02T00:00:00Z"),
    ];
    const folders = groupIntoDeliveryFolders(rows);
    expect(folders).toHaveLength(1);
    expect(folders[0]!.items.map((r) => r.id)).toEqual(["y", "z", "x"]);
  });

  it("orders folders by their newest item, newest folder first", () => {
    const rows = [
      row("old-single", null, "2026-01-01T00:00:00Z"),
      row("old-batch", "batch-old", "2026-01-02T00:00:00Z"),
      row("new-batch", "batch-new", "2026-08-01T00:00:00Z"),
    ];
    const folders = groupIntoDeliveryFolders(rows);
    expect(folders.map((f) => f.key)).toEqual(["batch-new", "batch-old", SINGLES_FOLDER_KEY]);
  });

  it("returns an empty array for no rows", () => {
    expect(groupIntoDeliveryFolders([])).toEqual([]);
  });

  it("labels a batch folder by its item count, and Singles distinctly", () => {
    const folders = groupIntoDeliveryFolders([
      row("a", "b1", "2026-08-01T00:00:00Z"),
      row("b", "b1", "2026-08-02T00:00:00Z"),
      row("c", null, "2026-08-03T00:00:00Z"),
    ]);
    const batch = folders.find((f) => f.key === "b1")!;
    const singles = folders.find((f) => f.key === SINGLES_FOLDER_KEY)!;
    expect(deliveryFolderLabel(batch)).toBe("Batch of 2 videos");
    expect(deliveryFolderLabel(singles)).toBe("Sent one at a time");
  });

  it("still renders a lone survivor of a batch as a batch folder, not Singles", () => {
    const folders = groupIntoDeliveryFolders([row("solo", "b2", "2026-08-01T00:00:00Z")]);
    expect(folders).toHaveLength(1);
    expect(folders[0]!.kind).toBe("batch");
    expect(deliveryFolderLabel(folders[0]!)).toBe("Batch of 1 video");
  });
});
