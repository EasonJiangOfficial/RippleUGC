import { expect, it } from "vitest";
import { isDriveFolderRolloutRefusal } from "../folder-rollout";
it("recognizes only the retained legacy campaign unique guard", () => {
  expect(isDriveFolderRolloutRefusal({ code: "P2002", meta: { target: ["campaignId"] } })).toBe(true);
  for (const error of [null, new Error("unrelated"), { code: "P2002", meta: { target: ["campaignId", "folderId"] } }, { code: "P2025", meta: { target: ["campaignId"] } }]) expect(isDriveFolderRolloutRefusal(error)).toBe(false);
});
