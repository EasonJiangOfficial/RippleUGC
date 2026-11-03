// @vitest-environment jsdom
/**
 * OrgResourcePicker's "add some to the library" empty-state link — the exact
 * vector an external review found still writing into UGM: this link is the
 * ONLY route from the admin's Editor Course/Roadmap tabs to resource
 * CREATION. It used to send the admin off `/admin` to `/community/resources`
 * (with a query param trying to carry admin intent along) — that page is
 * unreachable for an admin with no org, and the param didn't survive a
 * second in-page action anyway. It now points at the admin's OWN Editor
 * Resources TAB, which never leaves `/admin` — see
 * app/admin/components/AdminEditorResourcesTab.tsx and
 * lib/community/admin-platform-scope.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { OrgResourcePicker } from "@/components/org/OrgResourcePicker";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

const mockPathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname(),
}));

describe("empty-library link resolves per-surface", () => {
  it("points at the admin's OWN Editor Resources tab (still /admin) when rendered under /admin", () => {
    mockPathname.mockReturnValue("/admin");
    render(
      <OrgResourcePicker resources={[]} selectedIds={[]} onChange={() => {}} />,
    );
    const link = screen.getByRole("link", { name: /add some to the library/i });
    // Never a navigation off /admin — a tab switch on the SAME route.
    expect(link).toHaveAttribute("href", "/admin?tab=editor-resources");
  });

  it("a real community leader's own link is untouched", () => {
    mockPathname.mockReturnValue("/community/course");
    render(
      <OrgResourcePicker resources={[]} selectedIds={[]} onChange={() => {}} />,
    );
    const link = screen.getByRole("link", { name: /add some to the library/i });
    expect(link).toHaveAttribute("href", "/community/resources");
  });

  it("a real brand leader's own link is untouched and points at /brand/resources", () => {
    mockPathname.mockReturnValue("/brand/roadmap");
    render(
      <OrgResourcePicker resources={[]} selectedIds={[]} onChange={() => {}} />,
    );
    const link = screen.getByRole("link", { name: /add some to the library/i });
    expect(link).toHaveAttribute("href", "/brand/resources");
  });
});

// Owner 2026-10-29 ("the ui need to match"): the attach picker is the app's
// Radix dropdown, driven open-then-click.
describe("attach picker (action picker)", () => {
  const RESOURCES = [
    { id: "r1", kind: "LINK" as const, title: "Brand brief" },
    { id: "r2", kind: "PDF" as const, title: "Hook guide" },
  ];

  it("appends the picked id once, then snaps back to the placeholder", async () => {
    mockPathname.mockReturnValue("/community/course");
    const onChange = vi.fn();
    render(
      <OrgResourcePicker resources={RESOURCES} selectedIds={["r1"]} onChange={onChange} />,
    );
    const trigger = screen.getByRole("combobox", { name: "Attach another resource" });
    // Already-attached resources are not offered again.
    expect(openOptions(trigger).map((o) => o.textContent)).toEqual(["[PDF] Hook guide"]);
    closeOptions();

    await pickOption(trigger, "[PDF] Hook guide");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["r1", "r2"]);
    expect(selectedText(trigger)).toBe("Attach a resource…");
  });

  it("is disabled with its reason when everything is attached", () => {
    mockPathname.mockReturnValue("/community/course");
    render(
      <OrgResourcePicker resources={RESOURCES} selectedIds={["r1", "r2"]} onChange={() => {}} />,
    );
    const trigger = screen.getByRole("combobox", { name: "No more resources to attach" });
    expect(trigger).toBeDisabled();
    expect(selectedText(trigger)).toBe("No more resources to attach");
  });
});
