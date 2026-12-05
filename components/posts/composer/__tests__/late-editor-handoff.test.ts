import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import {
  serializeBatchPostSettings,
  type ResolvedBatchPostSettings,
} from "@/components/posts/composer/batch-post-settings";
import { editorSubmitRefusal } from "@/lib/editor/submit-refusal";
import { planRefusalAction } from "@/lib/plan/refusal-action";
import { boostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";

// Execute the real callback bodies with their browser dependencies supplied.
// The legacy staged-file branch cannot be entered by a fresh V2 upload, but
// remains mounted for an in-flight legacy composer and must preserve its job.
const source = readFileSync("components/posts/composer/NewVideoComposer.tsx", "utf8");
const tree = ts.createSourceFile("composer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name: string, scope: Record<string, any>) {
  let arrow: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name && node.initializer && ts.isCallExpression(node.initializer)) arrow = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(tree);
  if (!arrow) throw new Error(`Missing actual callback ${name}`);
  const code = ts.transpileModule(`(${arrow.getText(tree)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.trim().replace(/;$/, "");
  return new Function("scope", `with (scope) { return ${code}; }`)(scope);
}

async function waitFor(
  ready: () => boolean,
  label: string,
  attempts = 50,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (ready()) return;
    // Yield to timers and I/O too. A Promise.resolve-only loop can starve the
    // request that is supposed to satisfy this handshake and hang the worker.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function fixture(reply: () => Promise<Response>) {
  const singleSettings: ResolvedBatchPostSettings = {
    rail: "BOOSTED",
    selectedAccountIds: ["account"],
    accounts: [
      {
        id: "account",
        platform: "INSTAGRAM",
        provider: "PARTNER",
        swelloInstagramAvailable: true,
        swelloFacebookCrosspostAvailable: true,
      },
    ],
    tiktokByAccount: {},
    youtubeByAccount: {},
    instagramByAccount: {},
    facebookByAccount: { account: false },
    swelloDefaultsByAccount: {},
    swelloSoundByAccount: {},
  };
  const scope: Record<string, any> = {
    review: undefined, exceedsTikTokDuration: false, needsTikTokPreview: false,
    accountIds: ["account"], settingsGaps: [], scheduledAt: "2099-09-07T18:00:00Z", leadTimeWarning: null, boostedUncovered: false, uncoveredReason: null,
    composerGenerationRef: { current: 0 }, editorAttemptBodyRef: { current: null }, editorContextRef: { current: null },
    submittingRef: { current: false }, editSubmitKeyRef: { current: null }, pendingEditorPostId: null,
    ensureDraft: vi.fn(async () => "saved-post"), caption: "Original caption", hashtags: "", campaignId: "deal",
    path: "plan", videoId: null, composerCampaignBoosted: true, premiumRail: true,
    tiktokSelected: [], youtubeSelected: [], instagramSelected: [], assets: [{ storagePath: "owned/clip" }],
    autoEdit: true, editorVideoCount: 1, editingAvailable: true, reference: { referenceVideoId: "ref" }, editorNotes: "  Original notes  ",
    serializeBatchPostSettings, singleSettings,
    safeJson: (res: Response) => res.json(), planRefusalAction, editorSubmitRefusal, boostedSaveNotice,
    loadEditGate: vi.fn(), notifyCreditsChanged: vi.fn(), setSubmitting: vi.fn(), setPlanRefusal: vi.fn(), setStep: vi.fn(),
    resetAll: vi.fn(), onCreated: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    fetch: vi.fn(async (url: string) => url.startsWith("/api/posts/") ? new Response("{}") : reply()),
  };
  scope.setPendingEditorPostId = (id: string | null) => { scope.pendingEditorPostId = id; };
  scope.setEditorRefusal = (value: unknown) => { scope.refusal = value; };
  scope.setAssets = (value: unknown) => { scope.assets = typeof value === "function" ? value(scope.assets) : value; };
  scope.sendToEditor = callback("sendToEditor", scope);
  scope.finish = callback("handleFinish", scope);
  return scope;
}
it.each(["INSUFFICIENT_CREDITS", "PLAN_NOT_ELIGIBLE", "TRIAL_EDIT_LIMIT"])("keeps the planned row and notes after late %s, then retries only editing", async (reason) => {
  let refused = true;
  const s = fixture(async () => refused ? new Response(JSON.stringify({ reason, error: "Late refusal" }), { status: 402 }) : new Response("{}"));
  await s.finish();
  expect(s.resetAll).not.toHaveBeenCalled();
  expect(s.onCreated).not.toHaveBeenCalled();
  expect(s.toast.success).not.toHaveBeenCalled();
  expect(s.pendingEditorPostId).toBe("saved-post");
  expect(s.editorNotes).toBe("  Original notes  ");
  expect(s.assets).toEqual([]);
  expect(s.refusal.discarded).toBe(true);
  expect(s.refusal.buyCredits).toBe(reason === "INSUFFICIENT_CREDITS");
  expect(s.loadEditGate).toHaveBeenCalledTimes(reason === "INSUFFICIENT_CREDITS" ? 1 : 0);
  if (reason === "INSUFFICIENT_CREDITS") expect(s.loadEditGate).toHaveBeenCalledWith(true);
  s.campaignId = "changed-deal"; s.reference = { referenceVideoId: "changed-reference" };
  s.assets = [{ storagePath: "owned/reuploaded" }]; refused = false;
  await s.finish();
  expect(s.fetch.mock.calls.filter(([url]: [string]) => url.startsWith("/api/posts/"))).toHaveLength(1);
  const edits = s.fetch.mock.calls.filter(([url]: [string]) => url === "/api/editing/requests").map(([, init]: any[]) => JSON.parse(init.body));
  expect(edits).toHaveLength(2);
  expect(edits[1].campaignId).toBe("deal");
  expect(edits[1].referenceVideoId).toBe("ref");
  expect(edits.map((body: any) => body.scheduledPostId)).toEqual(["saved-post", "saved-post"]);
  expect(s.resetAll).toHaveBeenCalledTimes(1);
});
it("retries a lost success response with the same key and no second schedule, including double click", async () => {
  let first = true;
  const s = fixture(async () => { if (first) { first = false; throw new Error("Lost response"); } return new Response("{}"); });
  await Promise.all([s.finish(), s.finish()]);
  const key = s.editSubmitKeyRef.current;
  expect(key).toBeTruthy();
  expect(s.assets).toHaveLength(1);
  expect(s.resetAll).not.toHaveBeenCalled();
  s.campaignId = "changed-deal"; s.reference = { referenceVideoId: "different-reference" }; s.editorNotes = "changed notes";
  await s.finish();
  const edits = s.fetch.mock.calls.filter(([url]: [string]) => url === "/api/editing/requests").map(([, init]: any[]) => JSON.parse(init.body));
  expect(edits.map((body: any) => body.clientKey)).toEqual([key, key]);
  expect(edits[1]).toEqual(edits[0]);
  expect(s.ensureDraft).toHaveBeenCalledTimes(1);
  expect(s.fetch.mock.calls.filter(([url]: [string]) => url.startsWith("/api/posts/"))).toHaveLength(1);
});

it("does not silently drop staged clips when the client tier changes before finish", async () => {
  const s = fixture(async () => new Response(JSON.stringify({ reason: "PLAN_NOT_ELIGIBLE", error: "Choose a plan" }), { status: 403 }));
  s.editingAvailable = false;
  await s.finish();
  expect(s.refusal.action.href).toBe("/pricing");
  expect(s.resetAll).not.toHaveBeenCalled();
  expect(s.toast.success).not.toHaveBeenCalled();
});
it("ignores a refusal whose body arrives after the composer was reset", async () => {
  let release!: (value: unknown) => void;
  const s = fixture(async () => ({ ok: false, json: () => new Promise((resolve) => { release = resolve; }) }) as Response);
  const pending = s.finish();
  await waitFor(() => typeof release === "function", "late refusal response");
  s.composerGenerationRef.current += 1;
  release({ reason: "INSUFFICIENT_CREDITS", error: "Late body" });
  await pending;
  expect(s.refusal).toBeUndefined();
  expect(s.assets).toHaveLength(1);
  expect(s.resetAll).not.toHaveBeenCalled();
});
it("does not infer discarded uploads or a credit upsell from an unknown error", () => {
  expect(editorSubmitRefusal({ error: "An upstream issue" })).toEqual({ message: "An upstream issue", action: null, buyCredits: false, discarded: false, invalidFiles: false });
});
it("keeps a later upload when a frozen retry refuses only its original submitted file", async () => {
  let first = true;
  const s = fixture(async () => { if (first) { first = false; throw new Error("Lost response"); } return new Response(JSON.stringify({ reason: "INSUFFICIENT_CREDITS" }), { status: 402 }); });
  await s.finish();
  s.assets.push({ storagePath: "owned/later-upload" });
  await s.finish();
  expect(s.assets).toEqual([{ storagePath: "owned/later-upload" }]);
});
it("an obsolete request cannot release a new composer's submit lock", async () => {
  let release!: (value: Response) => void;
  const s = fixture(() => new Promise((resolve) => { release = resolve; }));
  const pending = s.finish();
  await waitFor(() => typeof release === "function", "obsolete request");
  s.composerGenerationRef.current += 1;
  s.submittingRef.current = true;
  s.setSubmitting.mockClear();
  release(new Response("{}"));
  await pending;
  expect(s.submittingRef.current).toBe(true);
  expect(s.setSubmitting).not.toHaveBeenCalled();
});
it.each(["INVALID_ASSET_PATH", "UPLOAD_NOT_FOUND", "UNSUPPORTED_TYPE", "FILE_TOO_LARGE", "REQUEST_TOO_LARGE"])("thaws a confirmed %s response and sends replacement files with a new key", async (reason) => {
  let attempt = 0;
  const s = fixture(async () => { attempt += 1; if (attempt === 1) throw new Error("Lost reply"); if (attempt === 2) return new Response(JSON.stringify({ error: "Re-add the file", reason }), { status: 409 }); return new Response("{}"); });
  await s.finish();
  const originalKey = s.editSubmitKeyRef.current;
  s.assets.push({ storagePath: "owned/later" });
  await s.finish();
  expect(s.assets).toEqual([{ storagePath: "owned/later" }]);
  expect(s.refusal.invalidFiles).toBe(true);
  expect(s.refusal.discarded).toBe(false);
  expect(s.editorNotes).toBe("  Original notes  ");
  expect(s.editSubmitKeyRef.current).toBeNull();
  await s.finish();
  const bodies = s.fetch.mock.calls.filter(([url]: [string]) => url === "/api/editing/requests").map(([, init]: any[]) => JSON.parse(init.body));
  expect(bodies[2].storagePaths).toEqual(["owned/later"]);
  expect(bodies[2].clientKey).not.toBe(originalKey);
  expect(bodies[2].scheduledPostId).toBe("saved-post");
});
