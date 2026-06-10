// @vitest-environment jsdom
/**
 * Pins the admin chrome contract for the act-as theming work: /admin/* pages
 * are NEVER brand-themed. The admin layout is a plain passthrough — it must
 * not mount `BrandThemeInjector` (org theming belongs to app/brand/layout.tsx
 * and app/community/layout.tsx only), so even mid act-as the admin panel
 * keeps the default Ripple look.
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import AdminLayout from "@/app/admin/layout";

describe("AdminLayout", () => {
  it("renders children without any brand theme mount", () => {
    const { getByText } = render(
      <AdminLayout>
        <div>admin content</div>
      </AdminLayout>,
    );

    expect(getByText("admin content")).toBeTruthy();
    expect(document.querySelector("style[data-brand-theme]")).toBeNull();
  });
});
