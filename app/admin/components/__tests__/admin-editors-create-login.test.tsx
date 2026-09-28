// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, within } from "@testing-library/react";
import AdminEditorsTab from "../AdminEditorsTab";

configure({ asyncUtilTimeout: 5000 });
// One STABLE component per tag: a fresh function per render would remount the
// form on every state change and drop what the test typed.
vi.mock("framer-motion", () => {
  const cache = new Map<string, (props: Record<string, unknown>) => ReactNode>();
  return { motion: new Proxy({}, { get: (_target, tag) => {
    const key = String(tag);
    if (!cache.has(key)) cache.set(key, ({ children, initial: _i, animate: _a, exit: _e, transition: _t, layoutId: _l, ...props }) =>
      createElement(key, props, children as ReactNode));
    return cache.get(key);
  } }) };
});
vi.mock("../AdminPersonProfile", () => ({ AdminPersonProfile: () => null }));

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => (init?.method === "POST"
      ? { ok: true, userId: "u1", editorProfileId: "ep1", globalScope: true, platformSeatId: null }
      : { editors: [], earnings: [], requests: [], payoutsEnabled: false }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

describe("Add editor: reveal and hand-over", () => {
  it("toggles the password field between masked and visible", async () => {
    render(<AdminEditorsTab />);
    const field = await screen.findByLabelText(/Password/);
    expect(field).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("after a create, shows the login URL, full email and typed password once", async () => {
    render(<AdminEditorsTab />);
    fireEvent.change(await screen.findByLabelText("Account email"), { target: { value: " Lucky@Example.com " } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "Typed-Pass-123" } });
    fireEvent.click(screen.getByRole("button", { name: /Create editor/ }));

    const panel = await screen.findByTestId("shown-once-credentials");
    expect(within(panel).getByText("www.rippleugc.com/login")).toBeInTheDocument();
    expect(within(panel).getByText("lucky@example.com")).toBeInTheDocument();
    expect(within(panel).getByText("Typed-Pass-123")).toBeInTheDocument();
    expect(within(panel).getByText(/full email address, not a username/)).toBeInTheDocument();
    expect(within(panel).getByText(/6-digit code/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Copy password" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Copy login details" })).toBeInTheDocument();
    // The form itself is cleared: the panel is the only copy.
    expect(screen.getByLabelText(/Password/)).toHaveValue("");

    fireEvent.click(within(panel).getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("shown-once-credentials")).toBeNull();
    expect(screen.queryByText("Typed-Pass-123")).toBeNull();
  });

  it("a GRANT (no password) shows no credentials panel", async () => {
    render(<AdminEditorsTab />);
    fireEvent.change(await screen.findByLabelText("Account email"), { target: { value: "existing@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /Add editor/ }));
    await screen.findByText(/is now an editor/);
    expect(screen.queryByTestId("shown-once-credentials")).toBeNull();
  });
});
