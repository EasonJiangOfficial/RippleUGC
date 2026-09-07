// @vitest-environment jsdom
/**
 * AlertCard deep-link parity guard (lane B, finding 1).
 *
 * THE BUG: the `subject` switch in components/alerts/AlertCard.tsx built the
 * "View Creator →" href per subjectKind. Every branch deep-linked with the
 * subject's id on BOTH lenses — except the DEFAULT (creator) branch, whose
 * community arm was the bare roster `/community/creators`. So a community
 * leader clicking "View Creator →" on a creator alert landed on the member
 * LIST and had to hunt for the member the alert was about, even though
 * `app/community/creators/[id]/page.tsx` exists and the campaign branch
 * already linked to it.
 *
 * WHY THIS GUARD CAN ACTUALLY FAIL (the point of it):
 *  - The set of subject kinds is DERIVED from `OrgTrendAlertDTO` in
 *    lib/alerts/org-trend-feed.ts — the union that TYPES AlertCard's `alert`
 *    prop and carries the `subjectKind` literal the component switches on.
 *    Add a 5th arm and both the branch-coverage test and the fixture-coverage
 *    test go red until someone gives it a deep link and a fixture.
 *    (The first cut of this guard read the `OrgTrendSubjectKind` ALIAS
 *    instead. That alias is not referenced by the DTO — the DTO repeats the
 *    union independently — so a new DTO arm would have left this file GREEN:
 *    a guard that could not fail. The alias is now cross-checked AGAINST the
 *    DTO rather than trusted as the source.)
 *  - The switch branches are DERIVED from AlertCard.tsx's own source (comments
 *    stripped first — prose about this bug must not satisfy a regex), so a new
 *    branch that hardcodes a roster path instead of interpolating an id is
 *    caught structurally.
 *  - Behaviour is asserted by RENDERING, so a source-level template literal
 *    that resolves to `.../undefined` still fails.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { render, screen, cleanup } from "@testing-library/react";
import { AlertCard } from "@/components/alerts/AlertCard";
import type { OrgTrendAlertDTO } from "@/lib/alerts/org-trend-feed";
import type { AlertsVariant } from "@/components/alerts/useUnreadAlerts";

const ALERT_CARD_PATH = "components/alerts/AlertCard.tsx";
const ORG_FEED_PATH = "lib/alerts/org-trend-feed.ts";

function read(relPath: string): string {
  return readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

/** Strip `/* … *\/` and `//`-to-EOL so comment prose can never satisfy a match. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** The source text of one `export type X = …;` declaration. */
function unionDeclaration(source: string, typeName: string, relPath: string): string {
  const decl = new RegExp(`export type ${typeName}\\s*=\\s*([^;]+);`).exec(source);
  if (!decl) {
    throw new Error(
      `Could not find the ${typeName} declaration in ${relPath} — this guard's derivation is broken, fix it rather than deleting it.`,
    );
  }
  return decl[1];
}

/**
 * The subject kinds AlertCard must handle, DERIVED FROM `OrgTrendAlertDTO` —
 * the union that actually TYPES AlertCard's `alert` prop, whose arms carry the
 * `subjectKind: "…"` literal the component's switch discriminates on.
 *
 * Deliberately NOT read off the `OrgTrendSubjectKind` alias: nothing in the
 * DTO references that alias (the DTO spells its arms out again), so a new DTO
 * arm would not change it and every coverage assertion below would stay green
 * while AlertCard silently fell through to `default`. The alias is instead
 * cross-checked against this set further down.
 */
const SUBJECT_KINDS: readonly string[] = (() => {
  const src = stripComments(read(ORG_FEED_PATH));
  const union = unionDeclaration(src, "OrgTrendAlertDTO", ORG_FEED_PATH);
  const kinds = [...union.matchAll(/subjectKind:\s*"([a-zA-Z]+)"/g)].map(
    (m) => m[1],
  );
  if (kinds.length === 0) {
    throw new Error(
      `OrgTrendAlertDTO in ${ORG_FEED_PATH} yielded no subjectKind literals — this guard's derivation is broken, fix it rather than deleting it.`,
    );
  }
  return [...new Set(kinds)];
})();

/** The alias that CLAIMS to name the same set. Cross-checked, not trusted. */
const ALIASED_SUBJECT_KINDS: readonly string[] = (() => {
  const src = stripComments(read(ORG_FEED_PATH));
  const union = unionDeclaration(src, "OrgTrendSubjectKind", ORG_FEED_PATH);
  return [...union.matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1]);
})();

/** One `case`/`default` arm of AlertCard's `subject` switch, with its source. */
interface Branch {
  /** The subject kind this arm serves (`default` resolves to the residual). */
  readonly kind: string;
  /** Whether this arm is the `default:` fallthrough. */
  readonly isDefault: boolean;
  readonly source: string;
}

const BRANCHES: readonly Branch[] = (() => {
  const src = stripComments(read(ALERT_CARD_PATH));
  const start = src.indexOf("switch (alert.subjectKind)");
  if (start === -1) {
    throw new Error(
      `Could not find the subjectKind switch in ${ALERT_CARD_PATH} — this guard's derivation is broken, fix it rather than deleting it.`,
    );
  }
  const body = src.slice(start);
  const end = body.indexOf("})();");
  const switchBody = end === -1 ? body : body.slice(0, end);

  const segments = switchBody.split(/\n\s*(?:case "([a-zA-Z]+)":|(default):)/);
  const named: string[] = [];
  const raw: { kind: string | null; source: string }[] = [];
  // split() emits [preamble, cap1, cap2, text, cap1, cap2, text, …].
  for (let i = 1; i + 2 < segments.length; i += 3) {
    const caseKind = segments[i];
    const isDefault = segments[i + 1] === "default";
    const source = segments[i + 2] ?? "";
    if (caseKind) named.push(caseKind);
    raw.push({ kind: isDefault ? null : caseKind, source });
  }

  const residual = SUBJECT_KINDS.filter((k) => !named.includes(k));
  return raw.map(({ kind, source }) => ({
    kind: kind ?? (residual.length === 1 ? residual[0] : `<${residual.join("|")}>`),
    isDefault: kind === null,
    source,
  }));
})();

/** Every `/brand/…` or `/community/…` path literal inside one branch. */
function pathLiterals(source: string): string[] {
  return [
    ...source.matchAll(/(["'`])(\/(?:brand|community)\/[^"'`]*)\1/g),
  ].map((m) => m[2]);
}

describe("AlertCard · the derivation reads the type that actually discriminates", () => {
  it("derives a non-empty subject-kind union and a non-empty branch list", () => {
    expect(SUBJECT_KINDS.length).toBeGreaterThan(1);
    expect(BRANCHES.length).toBeGreaterThan(1);
  });

  it("AlertCard's `alert` prop really is typed by the union we parsed", () => {
    const src = stripComments(read(ALERT_CARD_PATH));
    expect(
      src,
      `AlertCard no longer declares \`alert: OrgTrendAlertDTO\` — this guard derives its coverage set from that union, so re-point the derivation at whatever types the prop now.`,
    ).toMatch(/alert:\s*OrgTrendAlertDTO/);
    expect(src).toMatch(/switch \(alert\.subjectKind\)/);
  });

  it("the OrgTrendSubjectKind alias agrees with the DTO union it claims to name", () => {
    // The alias is NOT this guard's source (nothing in the DTO references it,
    // so it can silently fall behind). It is asserted here instead, which is
    // the only way a drifted alias becomes visible.
    expect(
      [...ALIASED_SUBJECT_KINDS].sort(),
      "OrgTrendSubjectKind and OrgTrendAlertDTO no longer describe the same set of subject kinds — one of them was extended without the other.",
    ).toEqual([...SUBJECT_KINDS].sort());
  });

  it("every subject kind is served by exactly one branch (default covers the residual)", () => {
    expect([...BRANCHES.map((b) => b.kind)].sort()).toEqual(
      [...SUBJECT_KINDS].sort(),
    );
  });
});

describe("AlertCard · every branch deep-links with the subject id on BOTH lenses", () => {
  it.each(BRANCHES.map((b) => [b.kind, b] as const))(
    "%s branch has a brand AND a community href, both interpolating an id",
    (_kind, branch) => {
      const literals = pathLiterals(branch.source);
      expect(
        literals.filter((l) => l.startsWith("/brand/")),
      ).toHaveLength(1);
      expect(
        literals.filter((l) => l.startsWith("/community/")),
      ).toHaveLength(1);
      // A bare roster path (no `${…}`) is exactly the regression this catches.
      for (const literal of literals) {
        expect(
          literal,
          `${branch.kind} branch links to "${literal}" — that is a static list page, not a deep link to the alert's subject. Interpolate the subject id like its sibling branches do.`,
        ).toContain("${");
      }
    },
  );
});

/**
 * Rendered fixtures — one per subject kind. `linkedId` is the id the card's
 * primary link must resolve to; for `campaign` that is deliberately the OWNING
 * CREATOR's id (org dashboards have no per-campaign detail page — see the
 * comment on CampaignTrendAlertDTO.creatorId).
 */
const BASE = {
  id: "alert-1",
  severity: "WARN" as const,
  group: "NEEDS_ATTENTION" as const,
  title: "Something changed",
  message: "Something changed this week.",
  context: null,
  readAt: null,
  dismissedAt: null,
  lastTriggeredAt: "2026-06-10T05:30:00.000Z",
  createdAt: "2026-06-10T05:30:00.000Z",
};

const FIXTURES: Record<
  string,
  { readonly alert: OrgTrendAlertDTO; readonly linkedId: string }
> = {
  creator: {
    linkedId: "creator-id-1",
    alert: {
      ...BASE,
      subjectKind: "creator",
      creatorId: "creator-id-1",
      creatorName: "Alice",
      creatorImage: null,
      alertType: "MOMENTUM_DECLINE",
    } as OrgTrendAlertDTO,
  },
  editor: {
    linkedId: "editor-id-1",
    alert: {
      ...BASE,
      subjectKind: "editor",
      editorId: "editor-id-1",
      editorName: "Eddie",
      editorImage: null,
      alertType: "EDITOR_QUEUE_BACKLOG",
    } as OrgTrendAlertDTO,
  },
  // TOMBSTONE (2026-08-08): a `va` fixture lived here (subjectKind "va",
  // alertType VA_WARMUP_BACKLOG, linking to /brand|community/team/va/<id>).
  // SUBJECT_KINDS is DERIVED from OrgTrendAlertDTO, so dropping the "va" arm of
  // that union is what removes this case — the guard still fails if a fixture
  // and a live subject kind ever drift apart.
  campaign: {
    linkedId: "creator-id-9",
    alert: {
      ...BASE,
      subjectKind: "campaign",
      campaignId: "campaign-id-1",
      campaignName: "Summer Drop",
      campaignImage: null,
      creatorId: "creator-id-9",
      alertType: "UNDER_DELIVERY",
    } as OrgTrendAlertDTO,
  },
};

const VARIANTS: readonly AlertsVariant[] = ["brand", "community"];

describe("AlertCard · rendered deep links carry the subject id", () => {
  it("has a fixture for every subject kind", () => {
    expect(Object.keys(FIXTURES).sort()).toEqual([...SUBJECT_KINDS].sort());
  });

  const cases = SUBJECT_KINDS.flatMap((kind) =>
    VARIANTS.map((variant) => [kind, variant] as const),
  );

  it.each(cases)("%s alert on the %s lens links to the subject's own page", (kind, variant) => {
    const fixture = FIXTURES[kind];
    render(
      <AlertCard
        alert={fixture.alert}
        variant={variant}
        onMarkRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    const href = links[0].getAttribute("href") ?? "";

    expect(href).toMatch(
      variant === "brand" ? /^\/brand\// : /^\/community\//,
    );
    expect(
      href.endsWith(`/${fixture.linkedId}`),
      `${kind}/${variant}: "${href}" must end with the subject id "${fixture.linkedId}" — a bare list page makes the "View …" button a dead end.`,
    ).toBe(true);
    expect(href).not.toContain("undefined");

    cleanup();
  });
});
