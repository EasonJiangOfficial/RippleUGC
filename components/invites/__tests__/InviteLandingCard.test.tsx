// @vitest-environment jsdom
/**
 * Regression coverage for `InviteLandingCard`'s raw-hex text contrast (PR
 * #799 fixed CSS-var themed surfaces via `--color-primary-foreground`; this
 * card sits OUTSIDE that system — it paints `brand.brandColors.primary`
 * directly via `style={{ background: primaryColor }}` on a monogram avatar
 * and two CTA buttons, with hardcoded `text-white`. A light brand primary
 * (e.g. cream/beige) made those glyphs/labels unreadable.
 *
 * The fix computes `readableForeground(primaryColor)` (lib/brand-theme.ts)
 * and applies it as an inline `color`, which — being an inline style —
 * wins over the Button component's `text-white` Tailwind class.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  InviteLandingCard,
  type InviteLandingBrand,
  type InviteLandingCampaign,
} from "@/components/invites/InviteLandingCard";
import {
  DEFAULT_ACCENT_PIGMENT,
  accentFillLabel,
  contrastRatio,
  PRIMARY_TEXT_CONTRAST_FLOOR,
} from "@/lib/brand-theme";

function brand(colors: InviteLandingBrand["brandColors"]): InviteLandingBrand {
  return {
    brandName: "Acme",
    brandLogo: null, // no logo → monogram avatar renders
    brandColors: colors,
  };
}

const campaign: InviteLandingCampaign = { paymentPerVideo: 10 };

const baseProps = {
  campaign,
  authStatus: "unauthenticated" as const,
  isBrand: false,
  primaryLabel: "Join now",
  primaryLoading: false,
  onPrimaryAction: () => {},
  loginHref: "/login",
  registerHref: "/register",
  registerLabel: "Sign up",
};

function monogram() {
  // The monogram avatar renders the brand's first initial with no
  // accessible name/role of its own — find it by its rendered text.
  return screen.getByText("A");
}

function registerCta() {
  return screen
    .getByRole("link", { name: /sign up/i })
    .querySelector("button")!;
}

describe("InviteLandingCard · raw-hex text contrast", () => {
  it("light brand primary: monogram avatar and CTA get DARK ink, not the hardcoded white", () => {
    render(
      <InviteLandingCard
        {...baseProps}
        brand={brand({ primary: "#f5f0e6" })}
      />,
    );

    expect(monogram()).toHaveStyle({ color: "#1a1a1a" });
    expect(registerCta()).toHaveStyle({ color: "#1a1a1a" });
  });

  it("dark brand primary: monogram avatar and CTA get WHITE text", () => {
    render(
      <InviteLandingCard
        {...baseProps}
        brand={brand({ primary: "#111111" })}
      />,
    );

    expect(monogram()).toHaveStyle({ color: "#ffffff" });
    expect(registerCta()).toHaveStyle({ color: "#ffffff" });
  });

  it("no brand color set: falls back to the accent fill, with a contrast-safe label", () => {
    render(<InviteLandingCard {...baseProps} brand={brand(null)} />);

    // ⛳ DERIVED, NOT COPIED. This asserted the literals "#3791E3"/"#000000"
    // until 2026-08-26 — V2's sky fill and its dark label. The catch-up merge
    // moved the shipped accent to production's #0a66ed, and a test holding its
    // own copy of a palette value goes red on a legitimate palette change while
    // proving nothing about the property it is named for.
    const fill = DEFAULT_ACCENT_PIGMENT;
    const label = accentFillLabel(fill);
    expect(monogram()).toHaveStyle({ background: fill, color: label });
    expect(registerCta()).toHaveStyle({ background: fill, color: label });

    // The name of this case is "contrast-safe", so check the CONTRAST, which
    // the two lines above cannot: they would pass for any label the component
    // and the helper happened to agree on, including an unreadable one.
    expect(contrastRatio(label, fill)).toBeGreaterThanOrEqual(
      PRIMARY_TEXT_CONTRAST_FLOOR,
    );
  });

  it("authenticated non-brand primary action button also gets the computed color, not hardcoded white", () => {
    render(
      <InviteLandingCard
        {...baseProps}
        authStatus="authenticated"
        brand={brand({ primary: "#f5f0e6" })}
      />,
    );

    const primaryButton = screen.getByRole("button", { name: /join now/i });
    expect(primaryButton).toHaveStyle({ color: "#1a1a1a" });
  });

  it("shows the accept-seat outside-work warning BEFORE the join button when notice is set", () => {
    render(
      <InviteLandingCard
        {...baseProps}
        authStatus="authenticated"
        brand={brand({ primary: "#111111" })}
        notice={
          <p>
            A seat at Acme means you cannot claim new outside marketplace jobs.
            Jobs you already claimed will still finish.
          </p>
        }
      />,
    );
    const warning = screen.getByText(/cannot claim new outside marketplace jobs/i);
    const join = screen.getByRole("button", { name: /join now/i });
    expect(warning.compareDocumentPosition(join) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
