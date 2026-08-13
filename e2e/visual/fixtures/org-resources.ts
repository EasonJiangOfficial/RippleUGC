/**
 * Visual-verification fixtures — the Org Resources library (#1165) and the
 * attach-to-roadmap-step / attach-to-lesson wiring (#1166).
 *
 * Plain objects only, NEVER a query: `.env.local` in this repo points at the
 * PRODUCTION database (see e2e/visual/README.md). Every shape below mirrors
 * what the real endpoints project:
 *   - GET /api/org/resources[?folderId=]  → `LibraryContents`
 *     (lib/org/resources.ts `listFolderContents`)
 *   - GET /api/org/resources?all=1        → `{ resources: CatalogItem[] }`
 *     (lib/org/resources.ts `listAllOrgResources`)
 *   - GET /api/community/member/course    → `{ courses: [...] }`
 *   - GET /api/community/member/roadmap   → `{ roadmap: { steps: [...] } }`
 *   - GET /api/community/courses          → `{ courses: [...] }` (leader)
 *   - GET /api/community/roadmap          → `{ roadmap: { steps: [...] } }` (leader)
 */

export type ResourceKind = "IMAGE" | "PDF" | "VIDEO" | "LINK";

export interface FixtureFolder {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  createdAt: string;
  childFolderCount: number;
  resourceCount: number;
}

export interface FixtureResource {
  id: string;
  kind: ResourceKind;
  title: string;
  url: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  filename: string | null;
  folderId: string | null;
  sortOrder: number;
  createdAt: string;
  downloadUrl: string | null;
}

export interface LibraryContents {
  folderId: string | null;
  breadcrumbs: { id: string; name: string }[];
  folders: FixtureFolder[];
  resources: FixtureResource[];
}

const T = "2026-07-20T10:00:00.000Z";

/** A 214-character title — the "does a long resource name break the row"
 *  case the reviewer brief calls for. */
export const LONG_TITLE =
  "Q3 brand partnership onboarding checklist and creator style guide addendum " +
  "covering caption tone, hashtag policy, disclosure requirements, aspect " +
  "ratios, and the approved colour tokens for every placement we run";

function folder(
  id: string,
  name: string,
  parentId: string | null,
  childFolderCount: number,
  resourceCount: number,
  sortOrder = 0,
): FixtureFolder {
  return { id, name, parentId, sortOrder, createdAt: T, childFolderCount, resourceCount };
}

/** A stored (uploaded) resource — `downloadUrl` is the short-lived signed URL
 *  the real serializer mints; `url` stays null for non-LINK kinds. */
function file(
  id: string,
  kind: Exclude<ResourceKind, "LINK">,
  title: string,
  sizeBytes: number,
  folderId: string | null,
  opts: { downloadUrl?: string | null; filename?: string; mimeType?: string } = {},
): FixtureResource {
  return {
    id,
    kind,
    title,
    url: null,
    mimeType: opts.mimeType ?? null,
    sizeBytes,
    filename: opts.filename ?? null,
    folderId,
    sortOrder: 0,
    createdAt: T,
    downloadUrl: opts.downloadUrl === undefined ? `https://example.invalid/signed/${id}` : opts.downloadUrl,
  };
}

function link(id: string, title: string, url: string, folderId: string | null): FixtureResource {
  return {
    id,
    kind: "LINK",
    title,
    url,
    mimeType: null,
    sizeBytes: null,
    filename: null,
    folderId,
    sortOrder: 0,
    createdAt: T,
    downloadUrl: null,
  };
}

/** Root of the tree: three folders + one resource of each of the four kinds,
 *  plus the long-title row and a signing-failure row (`downloadUrl: null`,
 *  which the real serializer emits when `createSignedDownloadUrl` throws). */
export const ROOT_CONTENTS: LibraryContents = {
  folderId: null,
  breadcrumbs: [],
  folders: [
    folder("f-brand", "Brand kit", null, 2, 6, 0),
    folder("f-empty", "Legal & contracts", null, 0, 0, 1),
    folder("f-deep", "Deep archive", null, 1, 50, 2),
  ],
  resources: [
    file("r-img", "IMAGE", "Logo lockups (light + dark).png", 2_411_000, null, {
      filename: "logo-lockups.png",
      mimeType: "image/png",
    }),
    file("r-pdf", "PDF", "Brand guidelines v4.pdf", 12_800_000, null, {
      filename: "brand-guidelines-v4.pdf",
      mimeType: "application/pdf",
    }),
    file("r-vid", "VIDEO", "Sizzle reel — Q3 launch.mp4", 48_300_000, null, {
      filename: "sizzle-q3.mp4",
      mimeType: "video/mp4",
    }),
    link("r-link", "Style guide (Notion)", "https://www.notion.so/rippleugc/style-guide-9f2c1b7a4e5d4f0", null),
    file("r-long", "PDF", `${LONG_TITLE}.pdf`, 3_100_000, null, {
      filename: "long.pdf",
      mimeType: "application/pdf",
    }),
    // Signing failed for this one — the real serializer returns downloadUrl:null
    // and the row must degrade to plain, non-clickable text.
    file("r-unsigned", "VIDEO", "Archived cut (link expired).mov", 91_000_000, null, {
      downloadUrl: null,
    }),
  ],
};

export const EMPTY_ROOT_CONTENTS: LibraryContents = {
  folderId: null,
  breadcrumbs: [],
  folders: [],
  resources: [],
};

/** An EMPTY nested folder — the empty state seen with breadcrumbs above it. */
export const EMPTY_FOLDER_CONTENTS: LibraryContents = {
  folderId: "f-empty",
  breadcrumbs: [{ id: "f-empty", name: "Legal & contracts" }],
  folders: [],
  resources: [],
};

const KINDS: ResourceKind[] = ["IMAGE", "PDF", "VIDEO", "LINK"];

/** 50 resources in one folder, under a 6-level breadcrumb trail. */
export const DEEP_FOLDER_CONTENTS: LibraryContents = {
  folderId: "f-deep",
  breadcrumbs: [
    { id: "f-deep", name: "Deep archive" },
    { id: "f-d2", name: "2026" },
    { id: "f-d3", name: "Q3 — July through September" },
    { id: "f-d4", name: "Paid social" },
    { id: "f-d5", name: "Instagram Reels" },
    { id: "f-d6", name: "Approved masters (final, do not edit)" },
  ],
  folders: [folder("f-d7", "Working files", "f-deep", 0, 4)],
  resources: Array.from({ length: 50 }, (_, i) => {
    const kind = KINDS[i % 4];
    const id = `r-deep-${i}`;
    return kind === "LINK"
      ? link(id, `Reference link ${i + 1}`, `https://example.invalid/ref/${i + 1}`, "f-deep")
      : file(id, kind, `Approved master ${String(i + 1).padStart(2, "0")}.${kind.toLowerCase()}`, 900_000 * (i + 1), "f-deep");
  }),
};

export const LIBRARY_TREE: Record<string, LibraryContents> = {
  root: ROOT_CONTENTS,
  "f-brand": {
    folderId: "f-brand",
    breadcrumbs: [{ id: "f-brand", name: "Brand kit" }],
    folders: [folder("f-b1", "Logos", "f-brand", 0, 3), folder("f-b2", "Typography", "f-brand", 0, 2)],
    resources: [
      file("r-b1", "IMAGE", "Primary mark.svg", 18_400, "f-brand"),
      link("r-b2", "Colour tokens (Figma)", "https://figma.com/file/abc/tokens", "f-brand"),
    ],
  },
  "f-empty": EMPTY_FOLDER_CONTENTS,
  "f-deep": DEEP_FOLDER_CONTENTS,
};

// ── Picker catalog (GET /api/org/resources?all=1) ────────────────────────────

export interface CatalogItem {
  id: string;
  kind: ResourceKind;
  title: string;
}

export const PICKER_CATALOG: CatalogItem[] = [
  { id: "r-img", kind: "IMAGE", title: "Logo lockups (light + dark).png" },
  { id: "r-pdf", kind: "PDF", title: "Brand guidelines v4.pdf" },
  { id: "r-vid", kind: "VIDEO", title: "Sizzle reel — Q3 launch.mp4" },
  { id: "r-link", kind: "LINK", title: "Style guide (Notion)" },
  { id: "r-long", kind: "PDF", title: `${LONG_TITLE}.pdf` },
];

// ── Member-facing attachments ────────────────────────────────────────────────

export const MEMBER_ATTACHMENTS = [
  { id: "r-img", kind: "IMAGE" as const, title: "Logo lockups (light + dark).png", url: null, downloadUrl: "https://example.invalid/signed/r-img" },
  { id: "r-pdf", kind: "PDF" as const, title: "Brand guidelines v4.pdf", url: null, downloadUrl: "https://example.invalid/signed/r-pdf" },
  { id: "r-vid", kind: "VIDEO" as const, title: "Sizzle reel — Q3 launch.mp4", url: null, downloadUrl: "https://example.invalid/signed/r-vid" },
  { id: "r-link", kind: "LINK" as const, title: "Style guide (Notion)", url: "https://www.notion.so/rippleugc/style-guide", downloadUrl: null },
  { id: "r-long", kind: "PDF" as const, title: `${LONG_TITLE}.pdf`, url: null, downloadUrl: "https://example.invalid/signed/r-long" },
  { id: "r-unsigned", kind: "VIDEO" as const, title: "Archived cut (link expired).mov", url: null, downloadUrl: null },
];

/** GET /api/community/member/course — two lessons: one with attachments, one
 *  with none (the member-side "no attachments" case). Text-only content so the
 *  player never fires a `/play?asset=` signing fetch. */
export const MEMBER_COURSE_PAYLOAD = {
  courses: [
    {
      id: "c1",
      title: "Creator onboarding",
      summary: "Everything you need in week one.",
      modules: [
        {
          id: "m1",
          title: "Getting started",
          summary: null,
          lessons: [
            {
              id: "l1",
              title: "Set up your brand kit",
              description: "Pull the assets you'll need before your first post.",
              textContent:
                "Download the brand kit below, then set your profile up to match.\n\nEverything in Library resources is downloadable.",
              durationSec: null,
              resources: [{ label: "Legacy inline resource (pre-library)", url: "https://example.invalid/legacy" }],
              orgResources: MEMBER_ATTACHMENTS,
              sortOrder: 0,
              hasVideo: false,
              hasPdf: false,
              hasText: true,
              videoUrl: null,
              pdfUrl: null,
              finished: false,
              canFinish: true,
              lastPositionSec: 0,
              maxPositionSec: 0,
            },
            {
              id: "l2",
              title: "No attachments on this one",
              description: null,
              textContent: "This lesson has no library resources attached — the section must be absent, not empty.",
              durationSec: null,
              resources: null,
              orgResources: [],
              sortOrder: 1,
              hasVideo: false,
              hasPdf: false,
              hasText: true,
              videoUrl: null,
              pdfUrl: null,
              finished: false,
              canFinish: true,
              lastPositionSec: 0,
              maxPositionSec: 0,
            },
          ],
        },
      ],
    },
  ],
};

/** GET /api/community/member/roadmap. Step 1 carries every attachment kind,
 *  step 2 carries none. */
export const MEMBER_ROADMAP_PAYLOAD = {
  roadmap: {
    title: "First 30 days",
    steps: [
      {
        id: "s1",
        kind: "TODO",
        title: "Read the brand guidelines",
        description: "Skim the deck, then grab the asset pack.",
        week: 1,
        sortOrder: 0,
        weekTitle: "Orientation",
        startDayOffset: null,
        dueDayOffset: 3,
        startDate: null,
        dueDate: "2026-08-03T00:00:00.000Z",
        completedAt: null,
        status: "due",
        lessons: [],
        lessonsTotal: 0,
        lessonsFinished: 0,
        module: null,
        fields: [],
        orgResources: MEMBER_ATTACHMENTS,
      },
      {
        id: "s2",
        kind: "TODO",
        title: "Post your first Reel",
        description: null,
        week: 1,
        sortOrder: 1,
        weekTitle: "Orientation",
        startDayOffset: null,
        dueDayOffset: 7,
        startDate: null,
        dueDate: "2026-08-07T00:00:00.000Z",
        completedAt: null,
        status: "upcoming",
        lessons: [],
        lessonsTotal: 0,
        lessonsFinished: 0,
        module: null,
        fields: [],
        orgResources: [],
      },
    ],
  },
};

// ── Leader builders ──────────────────────────────────────────────────────────

/** GET /api/community/courses (leader course builder). */
export const LEADER_COURSE_PAYLOAD = {
  courses: [
    {
      id: "c1",
      title: "Creator onboarding",
      summary: null,
      published: true,
      modules: [
        {
          id: "m1",
          title: "Getting started",
          summary: null,
          sortOrder: 0,
          lessons: [
            {
              id: "l1",
              title: "Set up your brand kit",
              description: "Pull the assets you'll need.",
              videoPath: null,
              pdfPath: null,
              textContent: "Written lesson body.",
              durationSec: null,
              resources: null,
              sortOrder: 0,
              hasVideo: false,
              hasPdf: false,
              hasText: true,
              isEmpty: false,
              orgResources: [
                { id: "r-pdf", kind: "PDF", title: "Brand guidelines v4.pdf" },
                { id: "r-long", kind: "PDF", title: `${LONG_TITLE}.pdf` },
              ],
            },
            {
              id: "l2",
              title: "Nothing attached yet",
              description: null,
              videoPath: null,
              pdfPath: null,
              textContent: "Body.",
              durationSec: null,
              resources: null,
              sortOrder: 1,
              hasVideo: false,
              hasPdf: false,
              hasText: true,
              isEmpty: false,
              orgResources: [],
            },
          ],
        },
      ],
    },
  ],
};

/** GET /api/community/roadmap (leader roadmap builder) — the route returns
 *  `{ roadmap, steps, weeks }` as three sibling keys, see the builder's
 *  `reload()` (`rm.roadmap` / `rm.steps` / `rm.weeks`). */
export const LEADER_ROADMAP_PAYLOAD = {
  roadmap: {
    id: "rm1",
    title: "First 30 days",
    published: true,
    startDate: "2026-07-01T00:00:00.000Z",
  },
  steps: [
    {
      id: "s1",
      kind: "TODO",
      title: "Read the brand guidelines",
      description: "Skim the deck, then grab the asset pack.",
      startDayOffset: null,
      dueDayOffset: 3,
      week: 1,
      sortOrder: 0,
      notifyTeamOnComplete: false,
      lessons: [],
      module: null,
      fields: [],
      orgResources: [
        { id: "r-pdf", kind: "PDF", title: "Brand guidelines v4.pdf" },
        { id: "r-long", kind: "PDF", title: `${LONG_TITLE}.pdf` },
      ],
    },
    {
      id: "s2",
      kind: "TODO",
      title: "Nothing attached yet",
      description: null,
      startDayOffset: null,
      dueDayOffset: 7,
      week: 1,
      sortOrder: 1,
      notifyTeamOnComplete: false,
      lessons: [],
      module: null,
      fields: [],
      orgResources: [],
    },
  ],
  weeks: [{ weekNumber: 1, title: "Orientation" }],
};
