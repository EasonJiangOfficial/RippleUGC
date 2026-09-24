/** Read compatibility while old and new app versions overlap during rollout. */
export function currentDeliveryPaths(request: {
  status: string;
  videoCount: number;
  deliveredAssetPath: string | null;
  deliveries: ReadonlyArray<{ index: number; assetPath: string }>;
}): Array<{ index: number; assetPath: string }> {
  if (request.status !== "DELIVERED") return [];
  // Old clients write only the root path. A migrated slot may therefore be
  // stale after an old-client revision/redelivery, or absent for a new delivery.
  if (request.videoCount === 1) {
    return request.deliveredAssetPath
      ? [{ index: 0, assetPath: request.deliveredAssetPath }]
      : [];
  }
  return request.deliveries.filter((delivery) =>
    delivery.index >= 0 && delivery.index < request.videoCount);
}

export function currentDeliveredVideoCount(request: {
  status: string;
  videoCount: number;
  deliveredAssetPath: string | null;
  deliveredVideoCount: number;
}): number {
  if (request.status !== "DELIVERED") return 0;
  if (request.videoCount === 1) return request.deliveredAssetPath ? 1 : 0;
  return request.deliveredVideoCount;
}
