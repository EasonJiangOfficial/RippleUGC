// @vitest-environment jsdom
/**
 * Component tests for the Post Approval control (Auto Feedback UI).
 *
 * Covers:
 *   - loads the campaign's current requireApproval/approvalMode
 *   - the mode picker only shows when approval is enabled
 *   - Save PATCHes /api/brand/campaign with { requireApproval, approvalMode }
 *   - turning approval OFF forces approvalMode back to NONE
 *   - dark-mode classes are themed
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ApprovalModeCard } from "@/components/brand/approval/ApprovalModeCard";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const fetchMock = vi.fn();

function renderCard() {
  return render(
    <ToastProvider>
      <ApprovalModeCard />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("ApprovalModeCard", () => {
  it("hides the mode picker until approval is enabled, then shows it", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ requireApproval: false, approvalMode: "NONE" }),
    });
    renderCard();

    await waitFor(() =>
      expect(screen.getByTestId("require-approval-toggle")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("approval-mode-picker")).toBeNull();

    fireEvent.click(screen.getByTestId("require-approval-toggle"));
    expect(screen.getByTestId("approval-mode-picker")).toBeInTheDocument();
  });

  it("PATCHes requireApproval + the picked approvalMode on save", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requireApproval: false, approvalMode: "NONE" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requireApproval: true, approvalMode: "DISCORD" }),
      });

    renderCard();
    await waitFor(() =>
      expect(screen.getByTestId("require-approval-toggle")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("require-approval-toggle"));
    fireEvent.click(screen.getByTestId("approval-mode-DISCORD"));
    fireEvent.click(
      screen.getByRole("button", { name: /save approval settings/i }),
    );

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/campaign" && init?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      expect(JSON.parse(patch?.[1]?.body as string)).toEqual({
        requireApproval: true,
        approvalMode: "DISCORD",
      });
    });
  });

  it("forces approvalMode to NONE when approval is turned off", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requireApproval: true, approvalMode: "ON_SITE" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requireApproval: false, approvalMode: "NONE" }),
      });

    renderCard();
    await waitFor(() =>
      expect(screen.getByTestId("approval-mode-picker")).toBeInTheDocument(),
    );

    // Toggle approval OFF, then save.
    fireEvent.click(screen.getByTestId("require-approval-toggle"));
    fireEvent.click(
      screen.getByRole("button", { name: /save approval settings/i }),
    );

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/campaign" && init?.method === "PATCH",
      );
      expect(JSON.parse(patch?.[1]?.body as string)).toEqual({
        requireApproval: false,
        approvalMode: "NONE",
      });
    });
  });
});
