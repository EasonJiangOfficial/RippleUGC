// @vitest-environment jsdom
/**
 * CreateOrgCard — React Testing Library component test.
 *
 * This card is the admin "Create Brand Account" / "Create Community" block.
 * The whole point of the redesign is that the card IS the choice: the org type
 * is baked in per card and there is NO in-form account-type selector. These
 * tests pin exactly that wiring (what gets POSTed) plus the visible behaviour
 * the pure-helper tests can't see (collapse/expand, submit, reset, validation).
 *
 * framer-motion is stubbed to plain divs (props, incl. className, are dropped),
 * so assertions target text / labels / roles — never class names.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import CreateOrgCard from "@/app/admin/components/CreateOrgCard";
import type { CreateOrgForm } from "@/app/admin/components/createOrgForm";

type CreateResult = { success: boolean; error?: string; brandName?: string };

function setup(
  orgType: "BRAND" | typeof COMMUNITY_ORG_TYPE,
  createResult: CreateResult = { success: true, brandName: "Acme Corp" },
) {
  // Type the param so `.mock.calls[i][0]` is the posted form, not `never`.
  const onCreateBrand = vi.fn(
    async (_form: CreateOrgForm): Promise<CreateResult> => createResult,
  );
  const onLoadStats = vi.fn();
  render(
    <CreateOrgCard orgType={orgType} onCreateBrand={onCreateBrand} onLoadStats={onLoadStats} />,
  );
  return { onCreateBrand, onLoadStats };
}

/** Fill the three required fields once the form is open. */
async function fillRequired(
  name = "Acme Corp",
  email = "brand@example.com",
  password = "password123",
) {
  fireEvent.change(screen.getByPlaceholderText(/Acme Corp|Creator Catalyst/), {
    target: { value: name },
  });
  fireEvent.change(screen.getByPlaceholderText("brand@example.com"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByPlaceholderText("Min 8 characters"), {
    target: { value: password },
  });
}

describe("<CreateOrgCard /> — headings & collapsed state", () => {
  it("renders the BRAND heading and 'New Brand' toggle; form is collapsed", () => {
    setup("BRAND");
    expect(screen.getByRole("heading", { name: /Create Brand Account/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New Brand/i })).toBeInTheDocument();
    // Form fields not rendered until expanded.
    expect(screen.queryByPlaceholderText("brand@example.com")).not.toBeInTheDocument();
  });

  it("renders the COMMUNITY heading and 'New Community' toggle", () => {
    setup(COMMUNITY_ORG_TYPE);
    expect(screen.getByRole("heading", { name: /Create Community Account/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New Community/i })).toBeInTheDocument();
  });

  it("never renders an account-type selector (the card IS the choice)", async () => {
    const user = userEvent.setup();
    setup(COMMUNITY_ORG_TYPE);
    await user.click(screen.getByRole("button", { name: /New Community/i }));
    // There must be no "Account Type" label / Brand-vs-Community toggle anymore.
    expect(screen.queryByText(/Account Type/i)).not.toBeInTheDocument();
  });
});

describe("<CreateOrgCard /> — expand / collapse", () => {
  it("clicking the toggle expands the form, then collapses it", async () => {
    const user = userEvent.setup();
    setup("BRAND");
    await user.click(screen.getByRole("button", { name: /New Brand/i }));
    expect(screen.getByPlaceholderText("brand@example.com")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Cancel/i }));
    expect(screen.queryByPlaceholderText("brand@example.com")).not.toBeInTheDocument();
  });
});

describe("<CreateOrgCard /> — submit posts the correct baked-in orgType", () => {
  it("BRAND card calls onCreateBrand with orgType=BRAND", async () => {
    const user = userEvent.setup();
    const { onCreateBrand, onLoadStats } = setup("BRAND");
    await user.click(screen.getByRole("button", { name: /New Brand/i }));
    await fillRequired();
    await user.click(screen.getByRole("button", { name: /Create Brand Account/i }));

    await waitFor(() => expect(onCreateBrand).toHaveBeenCalledTimes(1));
    expect(onCreateBrand.mock.calls[0][0]).toMatchObject({
      orgType: "BRAND",
      brandName: "Acme Corp",
      email: "brand@example.com",
      password: "password123",
    });
    await waitFor(() => expect(onLoadStats).toHaveBeenCalledTimes(1));
  });

  it("COMMUNITY card calls onCreateBrand with orgType=COMMUNITY", async () => {
    const user = userEvent.setup();
    const { onCreateBrand } = setup(COMMUNITY_ORG_TYPE);
    await user.click(screen.getByRole("button", { name: /New Community/i }));
    await fillRequired("Creator Catalyst");
    await user.click(screen.getByRole("button", { name: /Create Community Account/i }));

    await waitFor(() => expect(onCreateBrand).toHaveBeenCalledTimes(1));
    expect(onCreateBrand.mock.calls[0][0]).toMatchObject({
      orgType: COMMUNITY_ORG_TYPE,
      brandName: "Creator Catalyst",
    });
  });
});

describe("<CreateOrgCard /> — validation (client-side, before any POST)", () => {
  it("does not call onCreateBrand when required fields are blank; shows an error", async () => {
    const user = userEvent.setup();
    const { onCreateBrand } = setup("BRAND");
    await user.click(screen.getByRole("button", { name: /New Brand/i }));
    await user.click(screen.getByRole("button", { name: /Create Brand Account/i }));

    expect(onCreateBrand).not.toHaveBeenCalled();
    expect(screen.getByText(/Email, password, and brand name are required/i)).toBeInTheDocument();
  });

  it("does not POST a password under 8 chars; shows the length error", async () => {
    const user = userEvent.setup();
    const { onCreateBrand } = setup("BRAND");
    await user.click(screen.getByRole("button", { name: /New Brand/i }));
    await fillRequired("Acme Corp", "brand@example.com", "short");
    await user.click(screen.getByRole("button", { name: /Create Brand Account/i }));

    expect(onCreateBrand).not.toHaveBeenCalled();
    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
  });
});

describe("<CreateOrgCard /> — server outcomes", () => {
  it("surfaces a server error (e.g. duplicate email) and does NOT reload stats", async () => {
    const user = userEvent.setup();
    const { onLoadStats } = setup("BRAND", {
      success: false,
      error: "A user with this email already exists.",
    });
    await user.click(screen.getByRole("button", { name: /New Brand/i }));
    await fillRequired();
    await user.click(screen.getByRole("button", { name: /Create Brand Account/i }));

    expect(await screen.findByText(/already exists/i)).toBeInTheDocument();
    expect(onLoadStats).not.toHaveBeenCalled();
  });

  it("on success shows a confirmation and clears the form fields", async () => {
    const user = userEvent.setup();
    setup("COMMUNITY", { success: true, brandName: "Creator Catalyst" });
    await user.click(screen.getByRole("button", { name: /New Community/i }));
    await fillRequired("Creator Catalyst");
    await user.click(screen.getByRole("button", { name: /Create Community Account/i }));

    expect(
      await screen.findByText(/Community "Creator Catalyst" created successfully/i),
    ).toBeInTheDocument();
    // Form stays open; fields are reset.
    expect((screen.getByPlaceholderText("brand@example.com") as HTMLInputElement).value).toBe("");
    expect((screen.getByPlaceholderText("Min 8 characters") as HTMLInputElement).value).toBe("");
  });
});

describe("<CreateOrgCard /> — independence of two cards", () => {
  it("renders two cards whose toggles act independently", async () => {
    const user = userEvent.setup();
    const onCreateBrand = vi.fn(async () => ({ success: true, brandName: "x" }));
    const onLoadStats = vi.fn();
    render(
      <div>
        <CreateOrgCard orgType="BRAND" onCreateBrand={onCreateBrand} onLoadStats={onLoadStats} />
        <CreateOrgCard
          orgType={COMMUNITY_ORG_TYPE}
          onCreateBrand={onCreateBrand}
          onLoadStats={onLoadStats}
        />
      </div>,
    );

    // Open ONLY the community card.
    await user.click(screen.getByRole("button", { name: /New Community/i }));

    // Exactly one open form (one email field) — the brand card is still closed.
    expect(screen.getAllByPlaceholderText("brand@example.com")).toHaveLength(1);
    // The brand card's toggle still reads "New Brand" (un-expanded).
    expect(screen.getByRole("button", { name: /New Brand/i })).toBeInTheDocument();
  });
});
