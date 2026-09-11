// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SwelloTikTokSettings } from "../SwelloTikTokSettings";
afterEach(cleanup);
const label = "Use this account’s posting defaults";
it("requires explicit consent and explains public account defaults without fetching", () => {
  const fetcher = vi.spyOn(global, "fetch");
  const onChange = vi.fn();
  render(<SwelloTikTokSettings accountId="account" username="synthetic" checked={false} onChange={onChange} />);
  expect(screen.getByRole("checkbox", { name: label })).not.toBeChecked();
  expect(screen.getByText("Posts are public. Swello uses the account’s comment, duet and stitch settings.")).toBeInTheDocument();
  expect(fetcher).not.toHaveBeenCalled(); expect(onChange).not.toHaveBeenCalled();
  fetcher.mockRestore();
});
it("is controlled and supports keyboard consent", async () => {
  const user = userEvent.setup(); const onChange = vi.fn();
  const { rerender } = render(<SwelloTikTokSettings accountId="account" username="synthetic" checked={false} onChange={onChange} />);
  await user.tab(); await user.keyboard(" "); expect(onChange).toHaveBeenCalledWith(true);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  rerender(<SwelloTikTokSettings accountId="account" username="synthetic" checked onChange={onChange} />);
  expect(screen.getByRole("checkbox")).toBeChecked();
  await user.keyboard(" "); expect(onChange).toHaveBeenLastCalledWith(false);
});
it("does not accept consent while disabled", async () => {
  const onChange = vi.fn(); render(<SwelloTikTokSettings accountId="account" username="synthetic" checked={false} onChange={onChange} disabled />);
  await userEvent.click(screen.getByText(label)); expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("checkbox")).toBeDisabled();
});
it("offers an optional manual-only music link with visible validation", () => {
  const change = vi.fn();
  const view = render(<SwelloTikTokSettings accountId="account" username="synthetic" checked onChange={vi.fn()} soundUrl="invalid" onSoundUrlChange={change} />);
  const input = screen.getByRole("textbox", { name: "TikTok music link (optional)" });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveTextContent("canonical HTTPS TikTok music link");
  fireEvent.change(input, { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  expect(change).toHaveBeenCalledWith("https://www.tiktok.com/music/synthetic-1234567890");
  view.rerender(<SwelloTikTokSettings accountId="account" username="synthetic" checked onChange={vi.fn()} />);
  expect(screen.queryByRole("textbox")).toBeNull();
});
