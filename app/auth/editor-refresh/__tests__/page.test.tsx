// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const update = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => ({ update }), signOut }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import EditorRefreshPage from "@/app/auth/editor-refresh/page";

beforeEach(() => { vi.clearAllMocks(); });

it.each(["EDITOR", "HEAD_EDITOR"])("refreshes a stale %s claim before entering the editor workspace", async role => {
  update.mockResolvedValue({ user: { role: "CREATOR", teamMemberships: [{ role }] } });
  render(<EditorRefreshPage />);
  expect(screen.getByText(/Refreshing your editor access/)).toBeTruthy();
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/editor"));
});

it("offers sign-in when a refresh cannot establish a current editor seat", async () => {
  update.mockResolvedValue({ user: { role: "CREATOR", teamMemberships: [] } });
  render(<EditorRefreshPage />);
  await waitFor(() => expect(screen.getByText("Please sign in again")).toBeTruthy());
  expect(replace).not.toHaveBeenCalled();
  signOut.mockResolvedValue(undefined);
  fireEvent.click(screen.getByText("Go to sign in"));
  await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirect: false }));
  expect(replace).toHaveBeenCalledWith("/login");
});
