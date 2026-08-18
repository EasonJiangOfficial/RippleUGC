import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function src(rel: string): string {
  return readFileSync(resolve(rel), "utf8");
}

describe("upload clips to editor — three surfaces", () => {
  it("planner table rows use SendClipsToEditorButton", () => {
    expect(src("components/posts/FootageWorkflowActions.tsx")).toContain(
      "SendClipsToEditorButton",
    );
  });

  it("New video composer upload step uses SendClipsToEditorButton", () => {
    expect(src("components/posts/composer/NewVideoComposer.tsx")).toContain(
      "SendClipsToEditorButton",
    );
  });

  it("post slideout uses SendClipsToEditorButton", () => {
    expect(src("components/posts/PlannerSlideout.tsx")).toContain(
      "SendClipsToEditorButton",
    );
  });
});
