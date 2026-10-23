/**
 * lib/api/failure-reason — the classifier that replaced a swallowed catch.
 *
 * The bug it exists for: `catch { toast.error("Failed to update status."); }`
 * on the Drive auto-post toggle. Ten distinct server refusals, one identical
 * six-word toast, no console line, no status code. These cases pin the
 * property that makes that impossible to reproduce: for EVERY failure shape
 * this API surface can produce, the user-facing string is different, and it
 * either carries the server's own words or names the class of problem — never
 * a bare "it failed".
 */
import { describe, it, expect } from "vitest";
import {
  classifyApiStatus,
  messageFromErrorPayload,
  readApiFailure,
  networkApiFailure,
  apiFailureToast,
  describeApiFailure,
  looksLikeErrorCode,
  type ApiFailureKind,
} from "@/lib/api/failure-reason";

/** Build a real Response so the reader is exercised through the web API. */
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("classifyApiStatus — the four things a user can DO about it", () => {
  const cases: ReadonlyArray<readonly [number, ApiFailureKind]> = [
    [401, "unauthenticated"],
    [402, "not-entitled"],
    [403, "not-entitled"],
    [404, "not-found"],
    [410, "not-found"],
    [400, "refused"],
    [409, "refused"],
    [422, "refused"],
    [429, "refused"],
    [500, "server"],
    [502, "server"],
    [503, "server"],
  ];

  it.each(cases)("%i → %s", (status, kind) => {
    expect(classifyApiStatus(status)).toBe(kind);
  });

  it("the plan gate (403) and a validation refusal (400) are NOT the same class", () => {
    expect(classifyApiStatus(403)).not.toBe(classifyApiStatus(400));
  });
});

describe("messageFromErrorPayload — every body shape this codebase returns", () => {
  it("plain { error: string }", () => {
    expect(
      messageFromErrorPayload({
        error: "No Drive watch folder configured for this campaign",
      }),
    ).toBe("No Drive watch folder configured for this campaign");
  });

  it("zod flatten under `details` — headline plus the field message", () => {
    expect(
      messageFromErrorPayload({
        error: "Invalid input",
        details: {
          formErrors: [],
          fieldErrors: { folderId: ["Invalid Drive folder id"] },
        },
      }),
    ).toBe("Invalid input (Invalid Drive folder id)");
  });

  it("the folder-validation shape { fieldErrors: { f: { code, message } } }", () => {
    expect(
      messageFromErrorPayload({
        error: "Drive folder validation failed",
        fieldErrors: {
          readyFolderId: {
            code: "READY_ALIASES_MAIN",
            message: "The READY folder must be different from the main folder",
          },
        },
      }),
    ).toBe(
      "Drive folder validation failed (The READY folder must be different from the main folder)",
    );
  });

  it("legacy flatten where `error` IS the field map", () => {
    expect(
      messageFromErrorPayload({ error: { folderId: ["Invalid Drive folder id"] } }),
    ).toBe("Invalid Drive folder id");
  });

  it("upstream/proxy { message }", () => {
    expect(messageFromErrorPayload({ message: "Bad gateway" })).toBe("Bad gateway");
  });

  it("does not duplicate a field message already inside the headline", () => {
    expect(
      messageFromErrorPayload({
        error: "Drive folder validation failed: no such folder",
        fieldErrors: { folderId: { message: "no such folder" } },
      }),
    ).toBe("Drive folder validation failed: no such folder");
  });

  it("returns null for shapes with nothing readable (so the caller falls back)", () => {
    expect(messageFromErrorPayload(undefined)).toBeNull();
    expect(messageFromErrorPayload(null)).toBeNull();
    expect(messageFromErrorPayload({})).toBeNull();
    expect(messageFromErrorPayload({ error: "   " })).toBeNull();
    expect(messageFromErrorPayload({ error: 42 })).toBeNull();
  });
});

describe("readApiFailure — never throws, always says something specific", () => {
  it("surfaces the plan gate's own words and marks it not-entitled", async () => {
    const failure = await readApiFailure(
      jsonResponse(403, { error: "This is a Pro feature. Upgrade to access it." }),
    );
    expect(failure.kind).toBe("not-entitled");
    expect(failure.status).toBe(403);
    expect(failure.reason).toBe("This is a Pro feature. Upgrade to access it.");
    expect(failure.fromServer).toBe(true);
  });

  it("surfaces the folder-less activation refusal verbatim", async () => {
    const failure = await readApiFailure(
      jsonResponse(400, {
        error:
          "Cannot activate auto-import: no Drive folder has been selected for this campaign yet. Set folderId (or readyFolderId) before activating.",
        code: "folder_not_selected",
      }),
    );
    expect(failure.kind).toBe("refused");
    expect(failure.code).toBe("folder_not_selected");
    expect(failure.reason).toMatch(/no Drive folder has been selected/);
  });

  it("reads the machine-readable code when the server sends one", async () => {
    const failure = await readApiFailure(
      jsonResponse(403, {
        error: "Read-only session: action blocked while viewing as a member",
        code: "read_only_session",
      }),
    );
    expect(failure.code).toBe("read_only_session");
  });

  it("an HTML 500 (Next's uncaught-throw response) degrades instead of exploding", async () => {
    const res = new Response("<!DOCTYPE html><h1>Internal Server Error</h1>", {
      status: 500,
      headers: { "Content-Type": "text/html" },
    });
    const failure = await readApiFailure(res);
    expect(failure.kind).toBe("server");
    expect(failure.status).toBe(500);
    expect(failure.fromServer).toBe(false);
    expect(failure.reason.length).toBeGreaterThan(0);
    // The unparseable body is kept for the console, not for the user.
    expect(failure.detail).toContain("Internal Server Error");
  });

  it("a completely empty body still produces a class-specific reason", async () => {
    const failure = await readApiFailure(new Response(null, { status: 404 }));
    expect(failure.kind).toBe("not-found");
    expect(failure.reason).toMatch(/no longer exists/i);
    expect(failure.detail).toBeNull();
  });

  it("EVERY status this endpoint can return yields a DISTINCT user-facing string", async () => {
    // This is the regression the whole module exists for: on main, all of
    // these produced the identical string "Failed to update status."
    const responses = [
      jsonResponse(401, { error: "Unauthorized" }),
      jsonResponse(403, { error: "This is a Pro feature. Upgrade to access it." }),
      jsonResponse(404, { error: "Campaign not found", code: "campaign_not_found" }),
      jsonResponse(404, {
        error: "No Drive watch folder configured for this campaign",
        code: "watch_folder_missing",
      }),
      jsonResponse(400, { error: "Invalid input", code: "invalid_input" }),
      jsonResponse(400, {
        error: "Cannot activate auto-import: no Drive folder has been selected",
        code: "folder_not_selected",
      }),
      jsonResponse(422, {
        error: "One or more accounts not found",
        code: "post_targets_rejected",
      }),
      jsonResponse(422, {
        error: "Drive folder validation failed",
        fieldErrors: { readyFolderId: { message: "aliases the main folder" } },
        code: "drive_folder_invalid",
      }),
      jsonResponse(409, {
        error: "Drive account changed during save, please retry",
        code: "drive_credentials_changed",
      }),
      new Response(null, { status: 500 }),
    ];

    const toasts = new Set<string>();
    for (const res of responses) {
      toasts.add(
        apiFailureToast("Couldn't resume auto-post", await readApiFailure(res)),
      );
    }
    toasts.add(
      apiFailureToast("Couldn't resume auto-post", networkApiFailure(new TypeError("Failed to fetch"))),
    );

    expect(toasts.size).toBe(responses.length + 1);
    for (const toast of toasts) {
      expect(toast).not.toBe("Failed to update status.");
      expect(toast.startsWith("Couldn't resume auto-post: ")).toBe(true);
    }
  });
});

describe("networkApiFailure — the case with no status at all", () => {
  it("is its own kind and keeps the raw error for the log only", () => {
    const failure = networkApiFailure(new TypeError("Failed to fetch"));
    expect(failure.kind).toBe("network");
    expect(failure.status).toBeNull();
    expect(failure.reason).toMatch(/could not reach the server/i);
    expect(failure.detail).toBe("TypeError: Failed to fetch");
  });

  it("survives a non-Error throw", () => {
    expect(networkApiFailure("boom").detail).toBe("boom");
  });
});

describe("apiFailureToast — a screenshot must be enough to diagnose", () => {
  it("appends the HTTP status so a support screenshot names the path", async () => {
    const failure = await readApiFailure(
      jsonResponse(403, { error: "This is a Pro feature. Upgrade to access it." }),
    );
    expect(apiFailureToast("Couldn't resume auto-post", failure)).toBe(
      "Couldn't resume auto-post: This is a Pro feature. Upgrade to access it. (HTTP 403)",
    );
  });

  it("omits the status when there never was one", () => {
    const toast = apiFailureToast("Couldn't resume auto-post", networkApiFailure(new Error("x")));
    expect(toast).not.toMatch(/HTTP/);
    expect(toast).toMatch(/^Couldn't resume auto-post: /);
  });
});

describe("describeApiFailure — the console line", () => {
  it("carries kind, status, code and the raw body slice", async () => {
    const line = describeApiFailure(
      "DriveAutoPost toggle",
      await readApiFailure(
        jsonResponse(400, { error: "nope", code: "folder_not_selected" }),
      ),
    );
    expect(line).toContain("[DriveAutoPost toggle]");
    expect(line).toContain("kind=refused");
    expect(line).toContain("status=400");
    expect(line).toContain("code=folder_not_selected");
    expect(line).toContain("folder_not_selected");
  });

  it("says status=none for a transport failure rather than inventing one", () => {
    expect(
      describeApiFailure("DriveAutoPost toggle", networkApiFailure(new Error("x"))),
    ).toContain("status=none");
  });
});

/**
 * ═══ A MACHINE TOKEN IS A `code`, NEVER A `reason` ═════════════════════════
 * The owner opened /editor/resources and read a red box saying "Forbidden"
 * beside a "Try again" button. The 403 itself was an authorization bug, but
 * the reason a raw token became USER COPY is that `reason` — documented as
 * "the reason to SHOW" — passed `{ error: "Forbidden" }` straight through.
 *
 * These fail against the pre-fix module, which returned `reason: "Forbidden"`
 * with `fromServer: true`.
 */
describe("readApiFailure keeps machine tokens out of the user-facing reason", () => {
  it.each([
    [403, "Forbidden", "not-entitled"],
    [401, "Unauthorized", "unauthenticated"],
    [404, "NotFound", "not-found"],
    [404, "resources_hidden", "not-found"],
    [400, "invalid_input", "refused"],
  ] as const)("%s %s never reaches `reason`", async (status, token, kind) => {
    const failure = await readApiFailure(jsonResponse(status, { error: token }));
    expect(failure.kind).toBe(kind);
    expect(failure.reason).not.toBe(token);
    expect(failure.reason).toMatch(/\s/); // a sentence, not a tag
    // Not discarded — moved to where a caller may BRANCH on it.
    expect(failure.code).toBe(token);
    // ...and it is honestly reported as ours, not the server's words.
    expect(failure.fromServer).toBe(false);
  });

  it("an explicit `code` still wins over the token in `error`", async () => {
    const failure = await readApiFailure(
      jsonResponse(404, { error: "resources_hidden", code: "nav_hidden" }),
    );
    expect(failure.code).toBe("nav_hidden");
    expect(failure.reason).not.toBe("resources_hidden");
  });

  it("a REAL sentence is still surfaced verbatim — this must not over-reach", async () => {
    const failure = await readApiFailure(
      jsonResponse(403, {
        error: "Resources are managed by your org. You can view them, not change them.",
      }),
    );
    expect(failure.reason).toMatch(/managed by your org/);
    expect(failure.fromServer).toBe(true);
    expect(failure.code).toBeNull();
  });

  it("looksLikeErrorCode: the two shapes, and what it must NOT flag", () => {
    for (const token of ["Forbidden", "resources_hidden", "NotFound", ""]) {
      expect(looksLikeErrorCode(token)).toBe(true);
    }
    for (const sentence of [
      "Folder not found",
      "This is a Pro feature. Upgrade to access it.",
    ]) {
      expect(looksLikeErrorCode(sentence)).toBe(false);
    }
  });
});
