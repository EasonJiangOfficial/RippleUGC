// @vitest-environment jsdom
/**
 * OrgResourcePicker's "add some to the library" empty-state link — the exact
 * vector an external review found still writing into UGM: this link is the
 * ONLY route from the admin's Editor Course/Roadmap tabs to resource
 * CREATION (there is no admin resources tab). It has to carry the
 * admin-platform-scope intent across a REAL navigation, or the destination
 * page (`/community/resources`) resolves the admin's own led org instead.
 * See lib/community/admin-platform-scope.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { OrgResourcePicker } from "@/components/org/OrgResourcePicker";

const mockPathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname(),
}));

describe("empty-library link carries the carry-through param ONLY from the admin surface", () => {
  it("appends adminPlatformScope=1 when rendered under /admin", () => {
    mockPathname.mockReturnValue("/admin");
    render(
      <OrgResourcePicker resources={[]} selectedIds={[]} onChange={() => {}} />,
    );
    const link = screen.getByRole("link", { name: /add some to the library/i });
    expect(link).toHaveAttribute(
      "href",
      "/community/resources?adminPlatformScope=1",
    );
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
