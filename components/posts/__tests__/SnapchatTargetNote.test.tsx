// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ adminRole: "USER" as string }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "viewer", adminRole: auth.adminRole } }, status: "authenticated" }) }));
import { SnapchatTargetNote } from "../SnapchatTargetNote";

const NOT_LANDED = "Snapchat didn't post this one. The credits for it are back.";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); auth.adminRole = "USER"; });

it("a creator sees Ripple's sentence and never the refund control", () => {
  render(<SnapchatTargetNote postId="p1" target={{ id: "t1", providerNote: NOT_LANDED, shareRefunded: true }} />);
  expect(screen.getByText(NOT_LANDED)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Refund Snapchat credits" })).toBeNull();
});

it("a creator with nothing to read sees nothing at all", () => {
  const { container } = render(<SnapchatTargetNote postId="p1" target={{ id: "t1", providerNote: null, shareRefunded: false }} />);
  expect(container.innerHTML).toBe("");
});

it("an admin refunds once through the admin route, then sees it done", async () => {
  auth.adminRole = "ADMIN";
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "REFUNDED", credits: 0.5 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const onRefunded = vi.fn();
  render(<SnapchatTargetNote postId="p 1" target={{ id: "t1", providerNote: null, shareRefunded: false }} onRefunded={onRefunded} />);
  fireEvent.click(screen.getByRole("button", { name: "Refund Snapchat credits" }));
  await waitFor(() => expect(screen.getByText("Snapchat credits refunded.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/admin/posts/p%201/snapchat-refund", expect.objectContaining({ method: "POST", body: JSON.stringify({ targetId: "t1" }) }));
  expect(onRefunded).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Refund Snapchat credits" })).toBeNull();
});

it("an admin sees a refused refund's reason and the button stays", async () => {
  auth.adminRole = "ADMIN";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Nothing was charged for this Snapchat account." }), { status: 409 })));
  render(<SnapchatTargetNote postId="p1" target={{ id: "t1", shareRefunded: false }} />);
  fireEvent.click(screen.getByRole("button", { name: "Refund Snapchat credits" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Nothing was charged for this Snapchat account."));
  expect(screen.getByRole("button", { name: "Refund Snapchat credits" })).toBeTruthy();
});

it("an already refunded share shows as done for an admin", () => {
  auth.adminRole = "ADMIN";
  render(<SnapchatTargetNote postId="p1" target={{ id: "t1", shareRefunded: true }} />);
  expect(screen.getByText("Snapchat credits refunded.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
