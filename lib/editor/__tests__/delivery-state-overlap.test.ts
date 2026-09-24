import { describe, expect, it } from "vitest";
import { currentDeliveredVideoCount, currentDeliveryPaths } from "../delivery-state";

describe("old-client delivery overlap", () => {
  const staleSlot = [{ index: 0, assetPath: "edit-deliveries/job/old.mp4" }];

  it("uses the root path for a one-video redelivery, despite a stale migrated slot", () => {
    const row = { status: "DELIVERED", videoCount: 1, deliveredVideoCount: 0,
      deliveredAssetPath: "edit-deliveries/job/new.mp4", deliveries: staleSlot };
    expect(currentDeliveryPaths(row)).toEqual([{ index: 0, assetPath: row.deliveredAssetPath }]);
    expect(currentDeliveredVideoCount(row)).toBe(1);
  });

  it("does not expose a stale slot during revision and accepts a new old-client delivery", () => {
    const row = { status: "CLAIMED", videoCount: 1, deliveredVideoCount: 1,
      deliveredAssetPath: null, deliveries: staleSlot };
    expect(currentDeliveryPaths(row)).toEqual([]);
    expect(currentDeliveredVideoCount(row)).toBe(0);
    expect(currentDeliveryPaths({ ...row, status: "DELIVERED", deliveredAssetPath: "edit-deliveries/job/new.mp4" }))
      .toEqual([{ index: 0, assetPath: "edit-deliveries/job/new.mp4" }]);
  });

  it("keeps multi-output slots authoritative", () => {
    const row = { status: "DELIVERED", videoCount: 2, deliveredVideoCount: 2,
      deliveredAssetPath: "edit-deliveries/job/a.mp4", deliveries: [
        { index: 0, assetPath: "edit-deliveries/job/a.mp4" },
        { index: 1, assetPath: "edit-deliveries/job/b.mp4" },
      ] };
    expect(currentDeliveryPaths(row)).toEqual(row.deliveries);
    expect(currentDeliveredVideoCount(row)).toBe(2);
  });
});
