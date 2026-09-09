// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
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
