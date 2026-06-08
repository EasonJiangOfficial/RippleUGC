/**
 * Pure, client-safe helpers for the admin "Create Brand" / "Create Community"
 * cards.
 *
 * This is a LEAF module: it imports only the client-safe Community constant
 * (`lib/community/constants`), never the `@/lib/community` barrel — so it can
 * be pulled into client components without dragging Prisma/ioredis into the
 * browser bundle.
 *
 * The two admin cards differ ONLY by the `orgType` they bake in. Everything
 * that branches on org type (copy, validation message, the value POSTed to the
 * create API) lives here as pure functions so it can be unit-tested without a
 * DOM, and so the React card stays a thin shell.
 */

import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** The two org sub-types an admin can create directly. */
export type OrgTypeOption = "BRAND" | typeof COMMUNITY_ORG_TYPE;

/** Shape POSTed (via the page callback) to `POST /api/admin/brands`. */
export interface CreateOrgForm {
  email: string;
  password: string;
  brandName: string;
  brandWebsite: string;
  brandLogo: string;
  primaryColor: string;
  secondaryColor: string;
  orgType: OrgTypeOption;
}

/** True iff the given org type is the metrics-only Community sub-type. */
export function isCommunityOrgType(orgType: OrgTypeOption): boolean {
  return orgType === COMMUNITY_ORG_TYPE;
}

/**
 * Human noun for an org type — "Community" or "Brand". Used in headings,
 * button labels and validation messages so the two cards read naturally.
 */
export function accountNoun(orgType: OrgTypeOption): "Community" | "Brand" {
  return isCommunityOrgType(orgType) ? "Community" : "Brand";
}

/** One-line description shown under each card's heading. */
export function accountDescription(orgType: OrgTypeOption): string {
  return isCommunityOrgType(orgType)
    ? "Metrics-only leader org (no posting, payouts, or pay-cycles)."
    : "Full brand suite — campaigns, posting, and creator payouts.";
}

/**
 * Fresh, empty form for a card of the given org type. The org type is baked in
 * — the card never offers a selector, so the value is fixed for the card's
 * lifetime. Reset after a successful create reuses this to clear the fields
 * while keeping the same org type.
 */
export function emptyCreateOrgForm(orgType: OrgTypeOption): CreateOrgForm {
  return {
    email: "",
    password: "",
    brandName: "",
    brandWebsite: "",
    brandLogo: "",
    primaryColor: "#3B82F6",
    secondaryColor: "#06B6D4",
    orgType,
  };
}

/**
 * Client-side validation mirroring the server's required-field + password rules
 * (`app/api/admin/brands/route.ts`). Returns `null` when the form is good to
 * submit, or a user-facing error string otherwise. The message is org-type
 * aware ("brand name" vs "community name").
 *
 * This is intentionally a fast pre-check; the server remains the source of
 * truth (and still re-validates), but catching it here avoids a round-trip and
 * gives the admin an immediate, correctly-worded error.
 */
export function validateCreateOrgForm(form: CreateOrgForm): string | null {
  const noun = accountNoun(form.orgType).toLowerCase();

  if (!form.email.trim() || !form.password || !form.brandName.trim()) {
    return `Email, password, and ${noun} name are required.`;
  }
  if (form.password.length < 8) {
    return "Password must be at least 8 characters.";
  }
  return null;
}
