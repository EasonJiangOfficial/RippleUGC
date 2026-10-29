// @vitest-environment jsdom
/**
 * "Which editor gets these clips?"
 *
 * Owner, 2026-08-19: *"creators can have eidtors in more than one org at once
 * and in that case all editors that theyre assigend should show up in all
 * surfaces where the creator sends raw clips to editors to edit, the creator
 * should be able to choose which editor its sending it to"*.
 *
 * Three shapes, and they are NOT symmetric:
 *   0 editors → unchanged: the disabled control with its visible reason.
 *   1 editor  → unchanged: no picker. A menu with one item is friction, and
 *               the button already carries that editor's name.
 *   2+        → the picker, defaulting to the post's own org, and the send
 *               names the picked editor in the PATCH body.
 *
 * Both `size` variants are covered because the four surfaces split across
 * them: `row` is the planner table, `panel` is the slide-out, the Plan flow's
 * clips step and /posts/[id].
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";
import type { ReactNode } from "react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SEND_CLIPS_NO_EDITOR_REASON } from "@/lib/editor/send-clips-copy";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/**
 * `parseSendClips` already swaps an unlisted default for the first editor, so
 * a stubbed server cannot hand the button an unlisted default. This seam
 * rewrites the parsed access AFTER the parse, so the button's own guard is
 * what the "missing from the roster" test exercises.
 */
type AccessState = import("@/components/posts/SendClipsAccess").SendClipsAccessState;
const accessOverride = vi.hoisted(() => ({
  current: null as null | ((a: AccessState) => AccessState),
}));
vi.mock("@/components/posts/SendClipsAccess", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/posts/SendClipsAccess")>();
  return {
    ...mod,
    useSendClipsAccess: (...args: Parameters<typeof mod.useSendClipsAccess>) => {
      const access = mod.useSendClipsAccess(...args);
      return accessOverride.current ? accessOverride.current(access) : access;
    },
  };
});

interface Editor {
  userId: string;
  name: string | null;
  brandId: string;
}

const SAM: Editor = { userId: "ed-sam", name: "Sam", brandId: "brand-a" };
const RILEY: Editor = { userId: "ed-riley", name: "Riley", brandId: "brand-b" };

const patches: unknown[] = [];

/** What GET /api/creator/editors answers, and what PATCH records. */
function stubServer(editors: Editor[], defaultEditorUserId: string | null) {
  patches.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            sendClips: {
              allowed: editors.length > 0,
              hasAssignedEditor: editors.length > 0,
              editorName: editors[0]?.name ?? null,
              label: editors[0]?.name
                ? `Send clips to ${editors[0].name}`
                : "Upload clips to your editor",
              editors,
              defaultEditorUserId,
            },
          }),
        };
      }
      // ⚠️ THE READS THIS AREA MAKES ARE NOT PATCHES, AND THE CATCH-ALL USED
      // TO SWALLOW THEM. `RawClipsArea` asks two questions on mount — the row
      // (`GET /api/posts/[id]`) and its editing request
      // (`GET /api/posts/[id]/edit-request`) — because a job already out at an
      // editor must replace this whole section rather than keep offering the
      // send (owner, 2026-08-27). Falling through to the recorder answered
      // BOTH with `creativePhase: "EDITING"`, i.e. "these clips are already
      // gone", so the area correctly rendered "Awaiting final video" and this
      // file's picker assertions had nothing to find.
      //
      // Answering them honestly is the fix. Nothing about the picker changed:
      // FILMING with no request is a post that has NOT been handed off, which
      // is the state every test in this file is written about.
      if (init?.method === undefined || init.method === "GET") {
        if (String(url).includes("/edit-request")) {
          return { ok: true, json: async () => ({ gate: null, request: null }) };
        }
        return {
          ok: true,
          json: async () => ({
            creativePhase: "FILMING",
            videoId: null,
            editedVideoId: null,
            assets: [],
          }),
        };
      }
      patches.push(JSON.parse(String(init?.body ?? "{}")));
      return { ok: true, json: async () => ({ creativePhase: "EDITING" }) };
    }),
  );
}

function mount(ui: ReactNode) {
  return render(<ToastProvider>{ui}</ToastProvider>);
}

function panel() {
  return (
    <SendClipsToEditorButton
          referenceVideoId="ref-1"
      postId="p1"
      creativePhase="FILMING"
      hasVideo
      size="panel"
      brandId="brand-a"
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  accessOverride.current = null;
});
afterEach(() => vi.unstubAllGlobals());

describe("two orgs, two editors", () => {
  it("offers BOTH editors, not only the post's own org", async () => {
    stubServer([SAM, RILEY], SAM.userId);
    mount(panel());
    const picker = await screen.findByTestId("send-clips-editor-picker");
    // The standard dropdown (owner 2026-10-29): open it to read its options.
    expect(openOptions(picker).map((o) => o.textContent)).toEqual([
      "Sam",
      "Riley",
    ]);
  });

  it("defaults to the editor the server pre-selected", async () => {
    stubServer([RILEY, SAM], SAM.userId);
    mount(panel());
    const picker = await screen.findByTestId("send-clips-editor-picker");
    expect(selectedText(picker)).toBe("Sam");
    expect(openOptions(picker).find((o) => o.textContent === "Sam")).toHaveAttribute(
      "data-state",
      "checked",
    );
    closeOptions();
    expect(await screen.findByText("Send clips to Sam")).toBeTruthy();
  });

  it("a default editor missing from the roster never becomes a hidden target", async () => {
    // The server's default left the roster: the trigger must show, and the
    // send must target, a listed destination, not a blank trigger over an
    // unknown id.
    stubServer([SAM, RILEY], SAM.userId);
    accessOverride.current = (a) => ({ ...a, defaultEditorUserId: "ed-gone" });
    mount(panel());
    const picker = await screen.findByTestId("send-clips-editor-picker");
    expect(selectedText(picker)).toBe("Sam");
    fireEvent.click(await screen.findByTestId("send-clips-to-editor"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0]).toEqual({
      footageAction: "HAND_OFF",
      handOffEditorUserId: SAM.userId,
    });
  });

  it("picking the second editor renames the button and SENDS to that editor", async () => {
    stubServer([SAM, RILEY], SAM.userId);
    mount(panel());
    const picker = await screen.findByTestId("send-clips-editor-picker");
    await pickOption(picker, "Riley");

    expect(await screen.findByText("Send clips to Riley")).toBeTruthy();

    fireEvent.click(screen.getByTestId("send-clips-to-editor"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0]).toEqual({
      footageAction: "HAND_OFF",
      handOffEditorUserId: RILEY.userId,
    });
  });

  it("the planner ROW gets the same choice", async () => {
    stubServer([SAM, RILEY], SAM.userId);
    mount(
      <SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo />,
    );
    expect(await screen.findByTestId("send-clips-editor-picker")).toBeTruthy();
  });

  it("picking on the planner ROW never opens the clickable row it sits in", async () => {
    stubServer([SAM, RILEY], SAM.userId);
    const openRow = vi.fn();
    mount(
      <div onClick={openRow} onPointerDown={openRow}>
        <SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo />
      </div>,
    );
    const picker = await screen.findByTestId("send-clips-editor-picker");
    // A real mouse opens Radix on pointerdown, which the row's own click guard
    // does not cover; the picker must stop it too.
    fireEvent.pointerDown(picker);
    await pickOption(picker, "Riley");
    expect(await screen.findByText("Send clips to Riley")).toBeTruthy();
    expect(openRow).not.toHaveBeenCalled();
  });
});

describe("one editor — no choice to make", () => {
  it("renders NO picker and keeps the editor's name on the button", async () => {
    stubServer([SAM], SAM.userId);
    mount(panel());
    expect(await screen.findByText("Send clips to Sam")).toBeTruthy();
    expect(screen.queryByTestId("send-clips-editor-picker")).toBeNull();
  });

  it("sends to that one editor without the creator choosing", async () => {
    stubServer([SAM], SAM.userId);
    mount(panel());
    fireEvent.click(await screen.findByTestId("send-clips-to-editor"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0]).toEqual({
      footageAction: "HAND_OFF",
      handOffEditorUserId: SAM.userId,
    });
  });
});

describe("no editor — the whole surface is gone", () => {
  // ⚠️ WAS "keeps the disabled control and its visible reason, with no
  // picker". Owner, 2026-08-21: a creator with no assigned editor sees no
  // clip-submission surface at all, so there is no control left to disable and
  // no reason left to print.
  it("renders no control, no reason and no picker (2026-08-21)", async () => {
    stubServer([], null);
    mount(panel());
    await waitFor(() => {
      expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    });
    // 2026-08-31: this testid now marks a VISUALLY HIDDEN node (the owner had
    // the grey sentence removed from the layout; `aria-describedby` keeps it
    // for screen readers). So `null` here still means what it always meant —
    // the whole surface is absent, not merely unstyled.
    expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
    expect(screen.queryByTestId("send-clips-editor-picker")).toBeNull();
    expect(screen.queryByText(SEND_CLIPS_NO_EDITOR_REASON)).toBeNull();
  });
});

/**
 * The heading, the per-post toggle and the picker must not name DIFFERENT
 * editors. They did: the heading and the toggle read the server's default
 * while the button read the creator's pick, so the slide-out said "Hand the
 * footage to Priya Raman" directly above a picker set to Sam Okafor.
 *
 * ⚠️ 2026-08-31 — THE HEADING HINT IS GONE, AND THAT IS THE POINT OF THE
 * INVERTED ASSERTION BELOW. Owner, screenshotting the "Raw clips for your
 * editor" card: *"remove the subtext"*. `rawClipsAreaHint()` was deleted with
 * it, so the sentence that used to carry the contradiction cannot carry one
 * again. The invariant this describe block exists for is UNCHANGED and still
 * checked on the two surfaces that survive (the toggle and the button); what
 * is added is a guard that the removed sentence stays removed, because a
 * "helpful" hint growing back here is exactly how the mismatch shipped the
 * first time.
 */
describe("no surface names one editor while another is selected", () => {
  it("with several editors the heading and toggle stay generic", async () => {
    stubServer([SAM, RILEY], SAM.userId);
    const { RawClipsArea } = await import("@/components/posts/RawClipsArea");
    mount(
      <RawClipsArea postId="p1">
        <SendClipsToEditorButton
          referenceVideoId="ref-1"
          postId="p1"
          creativePhase="FILMING"
          hasVideo
          size="panel"
          brandId="brand-a"
        />
      </RawClipsArea>,
    );
    expect(await screen.findByTestId("clips-dropzone")).toBeTruthy();
    // ⛔ REMOVED COPY, ASSERTED ABSENT (2026-08-31). No hint sentence under
    // the heading, generic or named.
    expect(screen.queryByText(/Hand the footage to/)).toBeNull();
    expect(screen.queryByText(/Not cut yet/)).toBeNull();
    expect(await screen.findByText("Send these to my editor")).toBeTruthy();
    // The choice, and the button, DO name someone. Awaited, not read straight
    // after the heading: the area and the control each fetch access for
    // themselves here (no provider), so they can settle a tick apart.
    expect(await screen.findByText("Send clips to Sam")).toBeTruthy();
  });

  it("with ONE editor everything names them", async () => {
    stubServer([SAM], SAM.userId);
    const { RawClipsArea } = await import("@/components/posts/RawClipsArea");
    mount(
      <RawClipsArea postId="p1">
        <SendClipsToEditorButton
          referenceVideoId="ref-1"
          postId="p1"
          creativePhase="FILMING"
          hasVideo
          size="panel"
        />
      </RawClipsArea>,
    );
    // The toggle names them; the deleted heading hint does not name anyone,
    // because it no longer exists (2026-08-31, owner: "remove the subtext").
    expect(await screen.findByText("Send these to Sam")).toBeTruthy();
    expect(screen.queryByText(/Hand the footage to/)).toBeNull();
    expect(await screen.findByText("Send clips to Sam")).toBeTruthy();
  });
});
