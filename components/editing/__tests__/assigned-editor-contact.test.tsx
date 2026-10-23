// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AssignedEditorContact } from "../AssignedEditorContact";
describe("assigned editor identity", () => {
  it("shows the username and copies a usable Discord mention", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(
      <AssignedEditorContact
        contact={{
          state: "ASSIGNED",
          name: "Editor",
          discordUsername: "real.editor",
          discordMention: "<@100000000000000011>",
        }}
      />,
    );
    expect(screen.getByText("@real.editor")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Copy editor Discord mention" }),
    );
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("<@100000000000000011>");
  });
  it("shows waiting without making up an identity", () => {
    render(
      <AssignedEditorContact
        contact={{
          state: "WAITING",
          name: null,
          discordUsername: null,
          discordMention: null,
        }}
      />,
    );
    expect(screen.getByText("Waiting for an editor")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("distinguishes an assigned editor with no Discord username", () => {
    render(
      <AssignedEditorContact
        contact={{
          state: "ASSIGNED",
          name: "Editor",
          discordUsername: null,
          discordMention: null,
        }}
      />,
    );
    expect(
      screen.getByText("Discord username unavailable"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
