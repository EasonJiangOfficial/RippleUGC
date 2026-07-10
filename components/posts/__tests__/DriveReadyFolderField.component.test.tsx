// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  DriveReadyFolderField,
  READY_FIELD_LABEL_COPY,
  READY_ULTRA_PAUSED_COPY,
  READY_UNSET_REVEAL_COPY,
  READY_SET_REVEAL_COPY,
} from "../DriveReadyFolderField";

/**
 * The four states the field must render (app/posts/create Drive card):
 *   1. Not connected: field not rendered (caller-gated) — verified indirectly
 *      via states 2-4, which are the only ones this component draws.
 *   2. Connected + READY set: compact summary, no bare input until "Change".
 *   3. Connected + READY unset + NOT Ultra: quiet line, no bare input until
 *      "Set a READY subfolder".
 *   4. Connected + READY unset + IS Ultra: input forced open + paused warning.
 */

describe("DriveReadyFolderField", () => {
  // ── State 2: connected + READY already set ────────────────────────────────
  describe("READY already set (state 2)", () => {
    it("shows a read-only summary and NO bare input until Change is clicked", async () => {
      render(
        <DriveReadyFolderField
          isUltra={false}
          readyFolderId="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          readyFolderName={null}
          value="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          onChange={() => {}}
        />,
      );

      // Compact summary line is present, truncated id shown.
      expect(screen.getByText(/READY subfolder:/i)).toBeInTheDocument();
      expect(screen.getByText(/1AbCdEfGhIjKlMnO\.\.\./)).toBeInTheDocument();
      // No bare input rendered while collapsed.
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      // No paused warning for a non-Ultra, READY-set folder.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      // Reveal it.
      await userEvent.click(
        screen.getByRole("button", { name: READY_SET_REVEAL_COPY }),
      );
      const input = screen.getByRole("textbox");
      expect(input).toBeInTheDocument();
      // Pre-filled with the current value.
      expect(input).toHaveValue("1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
      expect(screen.getByText(READY_FIELD_LABEL_COPY)).toBeInTheDocument();
    });

    it("prefers the saved folder NAME over the id in the summary", () => {
      render(
        <DriveReadyFolderField
          isUltra={false}
          readyFolderId="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          readyFolderName="Ready to post"
          value="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          onChange={() => {}}
        />,
      );
      expect(screen.getByText("Ready to post")).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });
  });

  // ── State 3: connected + READY unset + NOT Ultra ──────────────────────────
  describe("READY unset, not Ultra (state 3)", () => {
    it("shows a quiet line and NO bare input until Set a READY subfolder is clicked", async () => {
      render(
        <DriveReadyFolderField
          isUltra={false}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={() => {}}
        />,
      );

      // Quiet line pointing at the linked folder; no forced warning; no input.
      expect(screen.getByText(/Importing from the folder above/i)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

      // Reveal the (optional) input.
      await userEvent.click(
        screen.getByRole("button", { name: READY_UNSET_REVEAL_COPY }),
      );
      expect(screen.getByRole("textbox")).toBeInTheDocument();
      expect(screen.getByText(READY_FIELD_LABEL_COPY)).toBeInTheDocument();
      // Still no paused warning: blank is a valid working state here.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("never names the Ultra plan in the non-Ultra copy", () => {
      const { container } = render(
        <DriveReadyFolderField
          isUltra={false}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={() => {}}
        />,
      );
      expect(container.textContent?.toLowerCase()).not.toContain("ultra");
    });
  });

  // ── State 4: connected + READY unset + IS Ultra (LOAD-BEARING) ─────────────
  describe("READY unset, IS Ultra — fail closed (state 4)", () => {
    it("forces the input visible AND renders the paused-imports warning", () => {
      render(
        <DriveReadyFolderField
          isUltra={true}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={() => {}}
        />,
      );

      // The input is un-collapsed with no reveal click required.
      const input = screen.getByRole("textbox");
      expect(input).toBeInTheDocument();
      expect(screen.getByText(READY_FIELD_LABEL_COPY)).toBeInTheDocument();

      // The paused-imports warning renders.
      const alert = screen.getByRole("alert");
      expect(alert).toBeInTheDocument();
      expect(alert).toHaveTextContent(READY_ULTRA_PAUSED_COPY);
      expect(alert.textContent?.toLowerCase()).toContain("paused");

      // There is NO reveal control to collapse it away.
      expect(
        screen.queryByRole("button", { name: READY_UNSET_REVEAL_COPY }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: READY_SET_REVEAL_COPY }),
      ).not.toBeInTheDocument();
    });

    it("does NOT force the input once the Ultra folder has a READY subfolder set", () => {
      render(
        <DriveReadyFolderField
          isUltra={true}
          readyFolderId="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          readyFolderName={null}
          value="1AbCdEfGhIjKlMnOpQrStUvWxYz012345"
          onChange={() => {}}
        />,
      );
      // Back to the compact summary (state 2) — no warning, no bare input.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: READY_SET_REVEAL_COPY }),
      ).toBeInTheDocument();
    });

    it("wires the input to onChange", async () => {
      const onChange = vi.fn();
      render(
        <DriveReadyFolderField
          isUltra={true}
          readyFolderId={null}
          readyFolderName={null}
          value=""
          onChange={onChange}
        />,
      );
      await userEvent.type(screen.getByRole("textbox"), "x");
      expect(onChange).toHaveBeenCalledWith("x");
    });
  });
});
