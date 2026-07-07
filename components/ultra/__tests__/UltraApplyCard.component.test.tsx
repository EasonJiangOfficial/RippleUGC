// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UltraApplyCard } from "../UltraApplyCard";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy({}, {
      get: () => ({ children, ...props }: Record<string, unknown>) =>
        ReactMod.createElement("div", props, children as React.ReactNode),
    }),
  };
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "creator@test.com" } } }),
}));

describe("UltraApplyCard", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ application: { status: "PENDING" } }),
    })) as unknown as typeof fetch);
  });

  it("renders apply form and submits", async () => {
    const user = userEvent.setup();
    render(<UltraApplyCard />);
    expect(screen.getByText("Apply for Ripple Ultra")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("5000"), "8000");
    await user.type(screen.getByPlaceholderText("3"), "4");
    await user.type(screen.getByPlaceholderText("5"), "6");
    await user.click(screen.getByRole("button", { name: /submit application/i }));
    expect(fetch).toHaveBeenCalledWith("/api/ultra/apply", expect.objectContaining({ method: "POST" }));
  });
});
