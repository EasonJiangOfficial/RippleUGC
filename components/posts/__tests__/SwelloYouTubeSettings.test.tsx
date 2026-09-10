// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SwelloYouTubeSettings } from "../SwelloYouTubeSettings";
afterEach(cleanup);
it("requires explicit public/not-for-kids confirmation and preserves title input", () => {
  const onTitleChange = vi.fn(); const onChange = vi.fn();
  render(<SwelloYouTubeSettings accountId="synthetic" username="synthetic" title="Saved title" checked={false} onTitleChange={onTitleChange} onChange={onChange} />);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), { target: { value: "New title" } });
  expect(onTitleChange).toHaveBeenCalledWith("New title");
  fireEvent.click(screen.getByRole("checkbox", { name: /public and not made for kids/ }));
  expect(onChange).toHaveBeenCalledWith(true);
  expect(screen.queryByRole("combobox")).toBeNull();
});
it("retains consent but disables changes when unavailable", () => {
  render(<SwelloYouTubeSettings accountId="synthetic" username="synthetic" title="Saved" checked onTitleChange={vi.fn()} onChange={vi.fn()} disabled />);
  expect(screen.getByRole("checkbox")).toBeChecked(); expect(screen.getByRole("checkbox")).toBeDisabled(); expect(screen.getByRole("textbox")).toBeDisabled();
});
