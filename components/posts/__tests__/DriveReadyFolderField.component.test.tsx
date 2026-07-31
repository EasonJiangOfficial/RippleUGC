// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  DriveReadyFolderField,
  READY_FIELD_LABEL_COPY,
  READY_MANAGED_PAUSED_COPY,
  READY_SET_REVEAL_COPY,
  READY_CLEAR_COPY,
  READY_LEGACY_SUMMARY_PREFIX,
} from "../DriveReadyFolderField";

const READY_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";

/**
 * Spec (owner: "dont show ready folder to non ultra users"):
 *   1. UNROSTERED + no READY  ⇒ the field is not rendered at all.
 *   2. UNROSTERED + READY set ⇒ read-only summary + Clear, NO text input.
 *   3. ROSTERED + no READY   ⇒ input forced visible + paused warning (LOAD-BEARING).
 *   4. ROSTERED + READY set  ⇒ collapsed summary; Change reveals the input.
 *   5. Not connected         ⇒ caller-gated (the page mounts this component
 *      only in the connected branch; the not-connected branch shows the Connect
 *      button, unchanged). Represented here by the rostered-unset render, which is
 *      the "input shown" state the caller mounts.
 */

const noop = () => {};

describe("DriveReadyFolderField", () => {
  // ── State 1: unrostered + no READY → absent ────────────────────────────────
  describe("non-Rostered, no READY (state 1)", () => {
    it("renders NOTHING — no field, no input, no reveal, no summary", () => {
      const { container } = render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={noop}
          onClear={noop}
        />,
      );
      expect(container).toBeEmptyDOMElement();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("drive-ready-folder-field"),
      ).not.toBeInTheDocument();
    });

    it("still renders nothing when the buffer value is non-empty but nothing is persisted", () => {
      // The editable buffer is rostered-only; an unrostered user with no saved READY
      // must never surface the field regardless of transient buffer state.
      const { container } = render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={null}
          readyFolderName={null}
          value="https://drive.google.com/drive/folders/xyz"
          onChange={noop}
          onClear={noop}
        />,
      );
      expect(container).toBeEmptyDOMElement();
    });
  });

  // ── State 2: unrostered + READY set → read-only + Clear ─────────────────────
  describe("unrostered, legacy READY set (state 2)", () => {
    it("shows a read-only summary + Clear and NO text input", () => {
      render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={READY_ID}
          readyFolderName={null}
          value={READY_ID}
          onChange={noop}
          onClear={noop}
        />,
      );
      // Read-only summary with truncated id.
      expect(
        screen.getByText(
          new RegExp(READY_LEGACY_SUMMARY_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        ),
      ).toBeInTheDocument();
      expect(screen.getByText(/1AbCdEfGhIjKlMnO\.\.\./)).toBeInTheDocument();
      // Clear escape hatch present.
      expect(
        screen.getByRole("button", { name: READY_CLEAR_COPY }),
      ).toBeInTheDocument();
      // NO edit input, NO Change, NO paused warning.
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: READY_SET_REVEAL_COPY }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("calls onClear when Clear is clicked, and disables it while clearing", async () => {
      const onClear = vi.fn();
      const { rerender } = render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={READY_ID}
          readyFolderName={null}
          value={READY_ID}
          onChange={noop}
          onClear={onClear}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: READY_CLEAR_COPY }));
      expect(onClear).toHaveBeenCalledTimes(1);

      rerender(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={READY_ID}
          readyFolderName={null}
          value={READY_ID}
          onChange={noop}
          onClear={onClear}
          clearing={true}
        />,
      );
      expect(screen.getByRole("button", { name: READY_CLEAR_COPY })).toBeDisabled();
    });

    it("prefers the saved folder NAME over the id in the summary", () => {
      render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={READY_ID}
          readyFolderName="Ready to post"
          value={READY_ID}
          onChange={noop}
          onClear={noop}
        />,
      );
      expect(screen.getByText("Ready to post")).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });

    it("never names a plan tier in the unrostered copy", () => {
      const { container } = render(
        <DriveReadyFolderField
          isVaManaged={false}
          readyFolderId={READY_ID}
          readyFolderName={null}
          value={READY_ID}
          onChange={noop}
          onClear={noop}
        />,
      );
      expect(container.textContent?.toLowerCase()).not.toContain("ultra");
    });
  });

  // ── State 3: ROSTERED + no READY → forced input + warning (LOAD-BEARING) ──────
  describe("Rostered, no READY — fail closed (state 3, LOAD-BEARING)", () => {
    it("forces the input visible AND renders the paused-imports warning", () => {
      render(
        <DriveReadyFolderField
          isVaManaged={true}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={noop}
          onClear={noop}
        />,
      );
      // Input un-collapsed with no reveal click required.
      expect(screen.getByRole("textbox")).toBeInTheDocument();
      expect(screen.getByText(READY_FIELD_LABEL_COPY)).toBeInTheDocument();
      // Paused-imports warning renders.
      const alert = screen.getByRole("alert");
      expect(alert).toBeInTheDocument();
      expect(alert).toHaveTextContent(READY_MANAGED_PAUSED_COPY);
      expect(alert.textContent?.toLowerCase()).toContain("paused");
      // Cannot be collapsed: no reveal control, no Clear.
      expect(
        screen.queryByRole("button", { name: READY_SET_REVEAL_COPY }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: READY_CLEAR_COPY }),
      ).not.toBeInTheDocument();
    });

    it("wires the forced input to onChange", async () => {
      const onChange = vi.fn();
      render(
        <DriveReadyFolderField
          isVaManaged={true}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={onChange}
          onClear={noop}
        />,
      );
      await userEvent.type(screen.getByRole("textbox"), "x");
      expect(onChange).toHaveBeenCalledWith("x");
    });
  });

  // ── State 4: ROSTERED + READY set → collapsed summary + Change ────────────────
  describe("Rostered, READY set (state 4)", () => {
    it("shows a collapsed summary and NO input until Change is clicked", async () => {
      render(
        <DriveReadyFolderField
          isVaManaged={true}
          readyFolderId={READY_ID}
          readyFolderName={null}
          value={READY_ID}
          onChange={noop}
          onClear={noop}
        />,
      );
      // Collapsed summary; no warning; no bare input.
      expect(screen.getByText(/READY subfolder:/i)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      // No Clear for a rostered creator (Change edits instead).
      expect(
        screen.queryByRole("button", { name: READY_CLEAR_COPY }),
      ).not.toBeInTheDocument();

      // Change reveals the pre-filled input.
      await userEvent.click(
        screen.getByRole("button", { name: READY_SET_REVEAL_COPY }),
      );
      const input = screen.getByRole("textbox");
      expect(input).toBeInTheDocument();
      expect(input).toHaveValue(READY_ID);
      expect(screen.getByText(READY_FIELD_LABEL_COPY)).toBeInTheDocument();
    });
  });

  // ── State 5: caller-gated "input shown" (rostered-unset is what the caller mounts) ──
  describe("caller-gated input-shown state (state 5)", () => {
    it("shows the input in the rostered-unset state the connected caller mounts", () => {
      render(
        <DriveReadyFolderField
          isVaManaged={true}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={noop}
          onClear={noop}
        />,
      );
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });
  });
});
