// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SwelloYouTubeSettings } from "../SwelloYouTubeSettings";
afterEach(cleanup);
const show = (title: string, onTitleChange = vi.fn()) => render(<SwelloYouTubeSettings accountId="a" username="handle" title={title} checked onTitleChange={onTitleChange} onChange={vi.fn()} />);
// Owner, 2026-10-12: the boosted YouTube title follows the caption, so the field
// is plain "Title", is never required, and says where its text comes from.
it("labels the field Title, not required, with the caption helper", () => {
  show("From the caption");
  const input = screen.getByRole("textbox", { name: "Title" });
  expect(input).toHaveValue("From the caption");
  expect(input).not.toBeRequired();
  expect(input).toHaveAccessibleDescription("Uses your caption. Type to change it.");
  expect(screen.queryByText(/\*/)).toBeNull();
});
it("accepts an empty title and flags only one over 100 characters", () => {
  const view = show("");
  expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("aria-invalid", "false");
  view.rerender(<SwelloYouTubeSettings accountId="a" username="handle" title={"x".repeat(100)} checked onTitleChange={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("aria-invalid", "false");
  view.rerender(<SwelloYouTubeSettings accountId="a" username="handle" title={"x".repeat(101)} checked onTitleChange={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("aria-invalid", "true");
});
it("lets the creator type over the caption title", () => {
  const onTitleChange = vi.fn();
  show("From the caption", onTitleChange);
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Mine" } });
  expect(onTitleChange).toHaveBeenCalledWith("Mine");
});
it("keeps Not made for kids a checkbox", () => {
  show("T");
  expect(screen.getByRole("checkbox", { name: "Not made for kids" })).toBeChecked();
});
