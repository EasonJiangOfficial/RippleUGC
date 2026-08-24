/**
 * Shared validation for org-custom member statuses (MemberStatusDefinition) —
 * the statuses a brand/community team defines in settings and sets on each
 * member's card. Used by the /api/org/member-statuses routes so create and
 * rename enforce IDENTICAL rules.
 */
import type { OrgKind } from "@/lib/brand-auth";
import { isValidHex, parseHex, clampContrast, toHex, type RGB } from "@/lib/color";

/**
 * Resolve the REQUIRED `?orgKind=brand|community` query param that every
 * /api/org/member-status* request MUST carry, into the {@link OrgKind} the
 * routes hand to `requireOrgSession(orgKind)`.
 *
 * This is what makes the acting org EXPLICIT per workspace surface.
 * `requireOrgSession` with NO orgKind is brand-preferred (lib/brand-auth.ts):
 * a user holding BOTH a brand seat AND a community seat, acting on the COMMUNITY
 * surface, would otherwise silently read/create/rename/DELETE the BRAND org's
 * status definitions and assign against the brand org (wrong-tenant,
 * destructive). Community surfaces send "community"; brand surfaces send
 * "brand". A missing, duplicated, or unrecognized value is a 400 — never a
 * silent default or first-value-wins interpretation.
 *
 * (Type-only import of OrgKind → erased at compile, so this module carries no
 * server runtime into the client bundle where its types are consumed.)
 */
export function parseOrgKindParam(
  values: readonly string[],
): { orgKind: OrgKind; error: null } | { orgKind: null; error: string } {
  if (values.length === 1 && values[0] === "brand") {
    return { orgKind: "BRAND", error: null };
  }
  if (values.length === 1 && values[0] === "community") {
    return { orgKind: "COMMUNITY", error: null };
  }
  return {
    orgKind: null,
    error:
      "orgKind query param must appear exactly once as 'brand' or 'community'",
  };
}

/** Hard cap on definitions per org (keeps the card dropdown sane). */
export const MAX_MEMBER_STATUS_DEFINITIONS = 20;

/** Label length bounds (trimmed). */
export const MEMBER_STATUS_LABEL_MAX = 40;

/** Colors are stored as exactly "#RRGGBB" (6 hex digits, leading '#'). */
export const MEMBER_STATUS_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** The wire shape of one status definition (list/create/update responses). */
export interface MemberStatusDefinitionPayload {
  id: string;
  label: string;
  color: string;
  sortOrder: number;
}

/**
 * Validate + normalize a label. Returns the trimmed label, or an error string
 * suitable for a 400 body.
 */
export function parseStatusLabel(
  value: unknown,
): { label: string; error: null } | { label: null; error: string } {
  if (typeof value !== "string") {
    return { label: null, error: "Label is required" };
  }
  const label = value.trim();
  if (label.length === 0) {
    return { label: null, error: "Label is required" };
  }
  if (label.length > MEMBER_STATUS_LABEL_MAX) {
    return {
      label: null,
      error: `Label must be at most ${MEMBER_STATUS_LABEL_MAX} characters`,
    };
  }
  return { label, error: null };
}

/** Validate a "#RRGGBB" color. Returns the color or an error string. */
export function parseStatusColor(
  value: unknown,
): { color: string; error: null } | { color: null; error: string } {
  if (typeof value !== "string" || !MEMBER_STATUS_COLOR_RE.test(value)) {
    return { color: null, error: "Color must be a hex value like #4F46E5" };
  }
  return { color: value, error: null };
}

/** Case-insensitive duplicate-label check against an org's existing labels. */
export function isDuplicateLabel(
  label: string,
  existingLabels: readonly string[],
): boolean {
  const needle = label.toLowerCase();
  return existingLabels.some((l) => l.toLowerCase() === needle);
}

/**
 * The pair of CSS colours one status dot renders with: `light` for the light
 * surface, `dark` for the dark one.
 *
 * A status colour is DATA (which status this is), so it is exempt from the
 * blue-only accent rule. But data you cannot see communicates nothing, and the
 * dot is 8px: a near-white pick vanishes into the light pill, a near-black one
 * vanishes into the dark pill. This is the SAME defect and the SAME remedy as
 * lib/campaign-edge-color.ts, and it uses the same shared `clampContrast`, so a
 * campaign colour and a status colour cannot end up obeying two different
 * floors.
 *
 * The STORED value never changes. The owner's palette is exactly what they
 * chose; a colour that already clears the floor is returned byte-identical.
 * Clamping on save would rewrite the data and still be wrong for one theme,
 * which is why the picker does not do it and this does.
 *
 * Floor is WCAG 2.1 1.4.11 non-text contrast, 3:1 — the dot is a graphical
 * object, not text.
 */
/** `--surface-secondary`, the pill's own background, light theme then dark. */
const STATUS_PILL_LIGHT_SURFACE: RGB = [0xff, 0xff, 0xff];
const STATUS_PILL_DARK_SURFACE: RGB = [0x16, 0x17, 0x18];

/** WCAG 2.1 1.4.11 non-text contrast. */
export const STATUS_DOT_CONTRAST_FLOOR = 3;

export function statusDotColors(color: string | null | undefined): {
  light: string;
  dark: string;
} {
  if (!isValidHex(color)) {
    return { light: "var(--color-primary)", dark: "var(--color-primary)" };
  }
  const rgb = parseHex(color) as RGB;
  return {
    light: toHex(clampContrast(rgb, STATUS_PILL_LIGHT_SURFACE, STATUS_DOT_CONTRAST_FLOOR)),
    dark: toHex(clampContrast(rgb, STATUS_PILL_DARK_SURFACE, STATUS_DOT_CONTRAST_FLOOR)),
  };
}
