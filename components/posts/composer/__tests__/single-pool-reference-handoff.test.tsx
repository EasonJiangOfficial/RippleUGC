// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
const state = vi.hoisted(() => ({
  recipient: "ripple:pool",
  result: undefined as string | null | undefined,
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));
vi.mock("@/components/posts/SendClipsAccess", () => ({
  useSendClipsAccess: () => ({
    status: "ready",
    allowed: true,
    autoEditingEnabled: true,
    poolEligible: true,
    editors: [],
    hasAssignedEditor: false,
    defaultEditorUserId: null,
    editorName: null,
  }),
}));
vi.mock("@/components/posts/use-awaiting-editor", () => ({
  useAwaitingEditor: () => ({ awaiting: false, refresh: vi.fn() }),
  AwaitingEditorRefreshProvider: ({ children }: any) => children,
  useAwaitingEditorRefresh: () => vi.fn(),
}));
vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  ClipsHandoffPanel: ({ children }: any) => (
    <div>
      <input aria-label="Uploaded clip" defaultValue="kept.mp4" />
      {children}
    </div>
  ),
  useHasEditAssets: () => ({ hasStoredAssets: true, hasPendingUploads: false }),
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: ({ beforeHandOff, ensurePostId }: any) => (
    <div>
      <textarea aria-label="Editor notes" />
      <button
        onClick={async () => {
          const id = await ensurePostId();
          state.result = await beforeHandOff?.(id, state.recipient);
        }}
      >
        Test handoff
      </button>
    </div>
  ),
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({ open, onPicked }: any) =>
    open ? (
      <button
        onClick={() =>
          onPicked({
            referenceVideoId: "reference-1",
            type: "TREND_VIDEO",
            snapshot: { title: "Reference fixture" },
          })
        }
      >
        Pick reference fixture
      </button>
    ) : null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => null,
}));
import { NewVideoComposer } from "../NewVideoComposer";
beforeEach(() => {
  state.recipient = "ripple:pool";
  state.result = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: "draft-1" }),
      text: async () => JSON.stringify({ id: "draft-1" }),
    })),
  );
});
async function clips() {
  const u = userEvent.setup();
  render(
    <NewVideoComposer
      campaigns={[]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
  await u.click(screen.getByRole("button", { name: /^Plan/ }));
  await u.click(screen.getByRole("button", { name: /^Just one/ }));
  await u.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: "Test handoff" });
  return u;
}
it("stops pool send before HAND_OFF, opens the reference picker, and preserves clip and notes when picked", async () => {
  const u = await clips();
  await u.type(screen.getByLabelText("Editor notes"), "Keep the opening.");
  await u.click(screen.getByRole("button", { name: "Test handoff" }));
  await waitFor(() => expect(state.result).toMatch(/Choose a reference video/));
  await u.click(screen.getByRole("button", { name: "Pick reference fixture" }));
  expect(screen.getByLabelText("Editor notes")).toHaveValue(
    "Keep the opening.",
  );
  expect(screen.getByLabelText("Uploaded clip")).toHaveValue("kept.mp4");
  state.result = undefined;
  await u.click(screen.getByRole("button", { name: "Test handoff" }));
  await waitFor(() => expect(state.result).toBeNull());
});
it("requires a reference for an assigned editor too", async () => {
  state.recipient = "assigned-editor";
  const u = await clips();
  await u.click(screen.getByRole("button", { name: "Test handoff" }));
  await waitFor(() => expect(state.result).toMatch(/Choose a reference video/));
  expect(
    screen.queryByRole("button", { name: "Pick reference fixture" }),
  ).toBeInTheDocument();
});
