/**
 * Route-level tests for the admin offline-payment invoicing API
 * (app/api/admin/invoices/**). Covers:
 *  - AUTHZ on every route (401 unauthenticated, 403 non-admin, 200/201 admin)
 *  - VALIDATION (structure-required-fields, negative/zero/NaN inputs,
 *    dueDate ordering, payment methods, cross-tenant brandId)
 *  - Server-computed totals ignore client-supplied totals (tamper test)
 *  - NUMBERING (sequential, P2002-retry, year rollover, PATCH immutability)
 *  - LIFECYCLE (draft-only mutation, issue/mark-paid/void 409 boundaries)
 *  - issue() calls uploadBuffer exactly once with invoices/<id>.pdf
 *  - prefill() returns membership count + SiteSettings price
 *
 * Mocks: @/lib/admin-auth (requireAdmin), @/lib/prisma (in-memory store),
 * @/lib/storage (uploadBuffer/downloadFile — S3 is never hit in tests).
 * renderInvoicePdf (lib/invoice/invoice-pdf.ts) is stubbed by default in
 * beforeEach with a "%PDF-1.4 stub" buffer. The real render rasterises two
 * pages at ~300dpi through resvg and writes decoded font files to tmpdir —
 * CPU- and disk-bound work these lifecycle/CAS tests do not test. Under heavy
 * machine load it pushed issue()-based tests past 15-30 s timeouts. The render
 * pipeline is covered by invoice-pdf.test.ts; ONE test here
 * ("pdf() on a DRAFT invoice renders on-demand") restores the real renderer
 * to prove the route wiring produces real PDF bytes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => adminAuthMock.requireAdmin(...args),
}));

// ─── Storage mock (S3 never hit in tests) ───────────────────────────────────
const storageMock = vi.hoisted(() => ({
  uploadBuffer: vi.fn(async (..._args: unknown[]) => undefined),
  downloadFile: vi.fn(async (..._args: unknown[]) => new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])])),
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: (...args: unknown[]) => storageMock.uploadBuffer(...args),
  downloadFile: (...args: unknown[]) => storageMock.downloadFile(...args),
}));

// ─── Prisma mock — in-memory store ─────────────────────────────────────────
interface UserRow {
  id: string;
  email: string;
  role: "BRAND" | "CREATOR" | "VA";
  brandName: string | null;
}
interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  brandId: string;
  status: "DRAFT" | "ISSUING" | "ISSUED" | "PAID" | "VOID";
  structure: "SEAT_BASED" | "FLAT_MONTHLY";
  seats: number | null;
  perSeat: Prisma.Decimal | null;
  flatMonthly: Prisma.Decimal | null;
  currency: string;
  invoiceDate: Date;
  dueDate: Date | null;
  terms: string;
  periodLabel: string | null;
  subtotal: Prisma.Decimal;
  tax: Prisma.Decimal;
  total: Prisma.Decimal;
  paymentMethods: string[];
  notes: string | null;
  billToName: string;
  billToEmail: string | null;
  billToLine: string | null;
  coverNote: string | null;
  s3Path: string | null;
  issuanceAttemptId: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  issuedAt: Date | null;
  paidAt: Date | null;
}
interface LineItemRow {
  id: string;
  invoiceId: string;
  title: string;
  description: string | null;
  quantity: Prisma.Decimal;
  unitAmount: Prisma.Decimal;
  amount: Prisma.Decimal;
  sortOrder: number;
}

const store = vi.hoisted(() => ({
  users: new Map<string, UserRow>(),
  memberships: [] as { brandId: string }[],
  siteSettings: { brandSeatPriceUsd: 49 },
  invoices: new Map<string, InvoiceRow>(),
  lineItems: new Map<string, LineItemRow>(),
  seq: 0,
}));

function withLineItems(row: InvoiceRow) {
  const items = [...store.lineItems.values()]
    .filter((li) => li.invoiceId === row.id)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  return { ...row, lineItems: items };
}

function applySelect<T extends object>(row: T, select: Record<string, boolean> | undefined) {
  if (!select) return row;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(select)) {
    if (select[key]) out[key] = (row as Record<string, unknown>)[key];
  }
  return out;
}

function createLineItems(invoiceId: string, creates: Partial<LineItemRow>[]) {
  return creates.map((c, i) => {
    const row: LineItemRow = {
      id: `li-${++store.seq}`,
      invoiceId,
      title: c.title ?? "",
      description: c.description ?? null,
      quantity: c.quantity as Prisma.Decimal,
      unitAmount: c.unitAmount as Prisma.Decimal,
      amount: c.amount as Prisma.Decimal,
      sortOrder: c.sortOrder ?? i,
    };
    store.lineItems.set(row.id, row);
    return row;
  });
}

vi.mock("@/lib/prisma", () => {
  const prismaMock = {
    user: {
      findUnique: vi.fn(async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => {
        const row = store.users.get(where.id);
        if (!row) return null;
        return applySelect(row, select);
      }),
    },
    brandMembership: {
      count: vi.fn(async ({ where }: { where: { brandId: string } }) => {
        return store.memberships.filter((m) => m.brandId === where.brandId).length;
      }),
    },
    siteSettings: {
      findUnique: vi.fn(async () => ({ brandSeatPriceUsd: new Prisma.Decimal(store.siteSettings.brandSeatPriceUsd) })),
    },
    invoiceLineItem: {
      deleteMany: vi.fn(async ({ where }: { where: { invoiceId: string } }) => {
        for (const [id, li] of store.lineItems) {
          if (li.invoiceId === where.invoiceId) store.lineItems.delete(id);
        }
      }),
    },
    invoice: {
      findMany: vi.fn(async ({ where, include }: { where?: Record<string, unknown>; include?: { lineItems?: boolean } } = {}) => {
        let rows = [...store.invoices.values()];
        if (where?.brandId) rows = rows.filter((r) => r.brandId === where.brandId);
        if (where?.status) rows = rows.filter((r) => r.status === where.status);
        const invoiceNumberWhere = where?.invoiceNumber as { startsWith?: string } | undefined;
        if (invoiceNumberWhere?.startsWith) {
          rows = rows.filter((r) => r.invoiceNumber.startsWith(invoiceNumberWhere.startsWith!));
        }
        return include?.lineItems ? rows.map(withLineItems) : rows.map((r) => ({ invoiceNumber: r.invoiceNumber }));
      }),
      findUnique: vi.fn(async ({ where, include, select }: { where: { id: string }; include?: { lineItems?: boolean }; select?: Record<string, boolean> }) => {
        const row = store.invoices.get(where.id);
        if (!row) return null;
        if (select) return applySelect(row, select);
        return include?.lineItems ? withLineItems(row) : row;
      }),
      create: vi.fn(async ({ data, include }: { data: Record<string, unknown>; include?: { lineItems?: boolean } }) => {
        const id = `inv-${++store.seq}`;
        const now = new Date();
        const { lineItems, ...fields } = data;
        const row: InvoiceRow = {
          id,
          createdAt: now,
          updatedAt: now,
          issuedAt: null,
          paidAt: null,
          s3Path: null,
          issuanceAttemptId: null,
          ...fields,
        } as InvoiceRow;
        store.invoices.set(id, row);
        const nested = (lineItems as { create?: Partial<LineItemRow>[] } | undefined)?.create ?? [];
        createLineItems(id, nested);
        return include?.lineItems ? withLineItems(row) : row;
      }),
      update: vi.fn(async ({ where, data, include }: { where: { id: string }; data: Record<string, unknown>; include?: { lineItems?: boolean } }) => {
        const existing = store.invoices.get(where.id);
        if (!existing) throw new Error("not found");
        const { lineItems, ...fields } = data;
        const updated: InvoiceRow = { ...existing, ...fields, updatedAt: new Date() } as InvoiceRow;
        store.invoices.set(where.id, updated);
        const nested = (lineItems as { create?: Partial<LineItemRow>[] } | undefined)?.create;
        if (nested) createLineItems(where.id, nested);
        return include?.lineItems ? withLineItems(updated) : updated;
      }),
      // Compare-and-swap primitive backing the issue/mark-paid/void
      // concurrency fix: only applies the update (and reports count: 1) when
      // EVERY present predicate matches the row's CURRENT value — otherwise
      // count: 0, no write. Predicates are ANDed exactly like real Postgres
      // updateMany. Supported shapes (only what the routes actually use):
      //  - status: a plain string, or a `{ in: [...] }` set.
      //  - issuedAt: exact Date/null equality (legacy — no longer used by the
      //    route, kept inert for any caller that still passes it).
      //  - issuanceAttemptId: exact string/null equality — the per-attempt
      //    ownership token that scopes issue()'s compensating revert AND its
      //    finalize CAS to THIS request's own in-flight issuance (a foreign
      //    re-issuance writes a different token and is left untouched;
      //    collision-proof where a same-millisecond issuedAt was not).
      //  - s3Path: the `{ not: null }` shape used by mark-paid to require a
      //    fully-finalized (frozen-PDF) invoice before recording payment.
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status?: string | { in: string[] }; issuedAt?: Date | null; issuanceAttemptId?: string | null; s3Path?: { not: null } }; data: Record<string, unknown> }) => {
        const existing = store.invoices.get(where.id);
        if (!existing) return { count: 0 };
        const statusFilter = where.status;
        const statusMatches =
          statusFilter === undefined
            ? true
            : typeof statusFilter === "string"
              ? existing.status === statusFilter
              : Array.isArray(statusFilter.in) && statusFilter.in.includes(existing.status);
        const issuedAtFilter = where.issuedAt;
        const issuedAtMatches =
          issuedAtFilter === undefined
            ? true
            : existing.issuedAt instanceof Date && issuedAtFilter instanceof Date
              ? existing.issuedAt.getTime() === issuedAtFilter.getTime()
              : existing.issuedAt === issuedAtFilter;
        const attemptFilter = where.issuanceAttemptId;
        const attemptMatches =
          attemptFilter === undefined ? true : existing.issuanceAttemptId === attemptFilter;
        const s3PathFilter = where.s3Path;
        const s3PathMatches =
          s3PathFilter === undefined
            ? true
            : "not" in s3PathFilter && s3PathFilter.not === null
              ? existing.s3Path !== null
              : true;
        if (!statusMatches || !issuedAtMatches || !attemptMatches || !s3PathMatches) {
          return { count: 0 };
        }
        const updated: InvoiceRow = { ...existing, ...data, updatedAt: new Date() } as InvoiceRow;
        store.invoices.set(where.id, updated);
        return { count: 1 };
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        store.invoices.delete(where.id);
        for (const [id, li] of store.lineItems) {
          if (li.invoiceId === where.id) store.lineItems.delete(id);
        }
      }),
      // CAS-capable delete backing the DELETE-route race fix: only removes the
      // row (and cascade-deletes its line items, mirroring the schema's
      // onDelete: Cascade) when the current status matches `where.status`.
      // count: 0 with no write when it doesn't — exactly Postgres deleteMany.
      deleteMany: vi.fn(async ({ where }: { where: { id: string; status?: string | { in: string[] } } }) => {
        const existing = store.invoices.get(where.id);
        if (!existing) return { count: 0 };
        const statusFilter = where.status;
        const statusMatches =
          statusFilter === undefined
            ? true
            : typeof statusFilter === "string"
              ? existing.status === statusFilter
              : Array.isArray(statusFilter.in) && statusFilter.in.includes(existing.status);
        if (!statusMatches) return { count: 0 };
        store.invoices.delete(where.id);
        for (const [id, li] of store.lineItems) {
          if (li.invoiceId === where.id) store.lineItems.delete(id);
        }
        return { count: 1 };
      }),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      // The mock's tx === prisma itself. Model just enough of real Postgres
      // interactive-tx atomicity for the routes under test: snapshot every row
      // that EXISTS at tx start, and if the callback throws, revert those rows
      // to their snapshot value (undoing modifications + un-deleting). The
      // issue() CAS-then-throw-on-empty-reread rollback path depends on this.
      //
      // Rows INSERTED during the callback are deliberately LEFT intact on
      // rollback: in these tests a new row appearing mid-tx models a
      // concurrently-committed writer on a different connection (e.g. the P2002
      // numbering race plants the "winner" row as a create() side effect), and
      // real Postgres would NOT roll back another connection's committed write.
      // store.seq is likewise not rolled back (Postgres sequences don't).
      const snapshotInvoices = new Map(store.invoices);
      const snapshotLineItems = new Map(store.lineItems);
      try {
        return await callback(prismaMock);
      } catch (err) {
        for (const [k, v] of snapshotInvoices) store.invoices.set(k, v);
        for (const [k, v] of snapshotLineItems) store.lineItems.set(k, v);
        throw err;
      }
    }),
    // Raw-SQL escape hatch. The routes use it ONLY for the id-only settling row
    // lock (`SELECT "id" FROM "Invoice" WHERE "id" = <id> FOR UPDATE`) inside the
    // ambiguous-start / finalize reconcilers. A mock cannot reproduce real
    // Postgres FOR UPDATE blocking/wait semantics (see the MANDATORY concern in
    // the round-8 report), so this is an inert resolver: the store already reflects
    // the "settled" row on the same connection, and tests assert on the CALL
    // ORDER of $queryRaw relative to the revert write to prove the lock is taken.
    $queryRaw: vi.fn(async () => [] as unknown[]),
  };
  return { prisma: prismaMock };
});

// Import AFTER mocks so route modules pick them up.
import { GET as listGET, POST as createPOST } from "@/app/api/admin/invoices/route";
import { GET as prefillGET } from "@/app/api/admin/invoices/prefill/route";
import {
  GET as detailGET,
  PATCH as detailPATCH,
  DELETE as detailDELETE,
} from "@/app/api/admin/invoices/[id]/route";
import { GET as pdfGET } from "@/app/api/admin/invoices/[id]/pdf/route";
import { POST as issuePOST } from "@/app/api/admin/invoices/[id]/issue/route";
import { POST as markPaidPOST } from "@/app/api/admin/invoices/[id]/mark-paid/route";
import { POST as voidPOST } from "@/app/api/admin/invoices/[id]/void/route";
import * as invoicePdfModule from "@/lib/invoice/invoice-pdf";
import { prisma } from "@/lib/prisma";

const mp = prisma as unknown as {
  user: { findUnique: ReturnType<typeof vi.fn> };
  invoiceLineItem: { deleteMany: ReturnType<typeof vi.fn> };
  invoice: {
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
  $transaction: ReturnType<typeof vi.fn>;
  $queryRaw: ReturnType<typeof vi.fn>;
};

// Default render stub (see the file docblock). Per-test spies on the same
// method re-use this spy and override its implementation.
let defaultRenderStub: ReturnType<typeof vi.spyOn>;

afterEach(() => {
  defaultRenderStub?.mockRestore();
});

beforeEach(() => {
  defaultRenderStub = vi
    .spyOn(invoicePdfModule, "renderInvoicePdf")
    .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
  store.users.clear();
  store.memberships = [];
  store.invoices.clear();
  store.lineItems.clear();
  store.seq = 0;
  store.siteSettings.brandSeatPriceUsd = 49;

  store.users.set("brand-1", { id: "brand-1", email: "brand1@example.com", role: "BRAND", brandName: "Creator Catalyst" });
  store.users.set("brand-2", { id: "brand-2", email: "brand2@example.com", role: "BRAND", brandName: "Other Org" });
  store.users.set("creator-1", { id: "creator-1", email: "creator1@example.com", role: "CREATOR", brandName: null });
  store.memberships = Array.from({ length: 25 }, () => ({ brandId: "brand-1" }));

  adminAuthMock.requireAdmin.mockReset();
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });

  storageMock.uploadBuffer.mockReset();
  storageMock.uploadBuffer.mockResolvedValue(undefined);
  storageMock.downloadFile.mockReset();
  storageMock.downloadFile.mockResolvedValue(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])]));

  for (const fn of Object.values(mp.user)) if (typeof fn?.mockClear === "function") fn.mockClear();
  mp.invoice.findMany.mockClear();
  mp.invoice.findUnique.mockClear();
  mp.invoice.create.mockClear();
  mp.invoice.update.mockClear();
  mp.invoice.updateMany.mockClear();
  mp.invoice.delete.mockClear();
  mp.invoice.deleteMany.mockClear();
  mp.invoiceLineItem.deleteMany.mockClear();
  // Clear CALL HISTORY only — never mockReset (that would wipe the interactive-tx
  // implementation the issue() flow depends on). mockImplementationOnce overrides
  // in individual tests auto-consume, so nothing leaks across tests.
  mp.$transaction.mockClear();
  mp.$queryRaw.mockClear();
});

// ─── helpers ────────────────────────────────────────────────────────────────

const validPayload = () => ({
  brandId: "brand-1",
  structure: "SEAT_BASED",
  seats: 25,
  perSeat: 49,
  invoiceDate: "2026-07-15T00:00:00.000Z",
  dueDate: "2026-07-15T00:00:00.000Z",
  terms: "Due on receipt",
  periodLabel: "July 2026",
  billToName: "Creator Catalyst",
  billToEmail: "brand1@example.com",
  lineItems: [{ title: "Ripple UGC: Creator Access", quantity: 25, unitAmount: 49 }],
});

function jsonReq(url: string, method: string, body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    headers: { "Content-Type": "application/json" },
  });
}

async function createDraft(overrides: Record<string, unknown> = {}) {
  const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), ...overrides }));
  expect(res.status).toBe(201);
  const body = await res.json();
  return body.invoice;
}

function nonAdmin() {
  adminAuthMock.requireAdmin.mockResolvedValueOnce({
    userId: null,
    error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }) as unknown as ReturnType<typeof Response.json>,
  });
}
function unauth() {
  adminAuthMock.requireAdmin.mockResolvedValueOnce({
    userId: null,
    error: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) as unknown as ReturnType<typeof Response.json>,
  });
}

// ─── AUTHZ — every route ────────────────────────────────────────────────────

describe("AUTHZ", () => {
  it("GET list: 401 unauthenticated, 403 non-admin, 200 admin", async () => {
    unauth();
    expect((await listGET(jsonReq("/api/admin/invoices", "GET"))).status).toBe(401);
    nonAdmin();
    expect((await listGET(jsonReq("/api/admin/invoices", "GET"))).status).toBe(403);
    expect((await listGET(jsonReq("/api/admin/invoices", "GET"))).status).toBe(200);
  });

  it("POST create: 401 unauthenticated, 403 non-admin", async () => {
    unauth();
    expect((await createPOST(jsonReq("/api/admin/invoices", "POST", validPayload()))).status).toBe(401);
    nonAdmin();
    expect((await createPOST(jsonReq("/api/admin/invoices", "POST", validPayload()))).status).toBe(403);
  });

  it("GET prefill: 401 unauthenticated, 403 non-admin", async () => {
    unauth();
    expect((await prefillGET(jsonReq("/api/admin/invoices/prefill?brandId=brand-1", "GET"))).status).toBe(401);
    nonAdmin();
    expect((await prefillGET(jsonReq("/api/admin/invoices/prefill?brandId=brand-1", "GET"))).status).toBe(403);
  });

  it("GET/PATCH/DELETE [id]: 401 unauthenticated, 403 non-admin", async () => {
    const params = Promise.resolve({ id: "does-not-matter" });
    unauth();
    expect((await detailGET(jsonReq("/api/admin/invoices/x", "GET"), { params })).status).toBe(401);
    unauth();
    expect((await detailPATCH(jsonReq("/api/admin/invoices/x", "PATCH", validPayload()), { params })).status).toBe(401);
    unauth();
    expect((await detailDELETE(jsonReq("/api/admin/invoices/x", "DELETE"), { params })).status).toBe(401);

    nonAdmin();
    expect((await detailGET(jsonReq("/api/admin/invoices/x", "GET"), { params })).status).toBe(403);
    nonAdmin();
    expect((await detailPATCH(jsonReq("/api/admin/invoices/x", "PATCH", validPayload()), { params })).status).toBe(403);
    nonAdmin();
    expect((await detailDELETE(jsonReq("/api/admin/invoices/x", "DELETE"), { params })).status).toBe(403);
  });

  it("GET pdf / POST issue / mark-paid / void: 401 unauthenticated, 403 non-admin", async () => {
    const params = Promise.resolve({ id: "does-not-matter" });
    unauth();
    expect((await pdfGET(jsonReq("/api/admin/invoices/x/pdf", "GET"), { params })).status).toBe(401);
    unauth();
    expect((await issuePOST(jsonReq("/api/admin/invoices/x/issue", "POST"), { params })).status).toBe(401);
    unauth();
    expect((await markPaidPOST(jsonReq("/api/admin/invoices/x/mark-paid", "POST"), { params })).status).toBe(401);
    unauth();
    expect((await voidPOST(jsonReq("/api/admin/invoices/x/void", "POST"), { params })).status).toBe(401);

    nonAdmin();
    expect((await pdfGET(jsonReq("/api/admin/invoices/x/pdf", "GET"), { params })).status).toBe(403);
    nonAdmin();
    expect((await issuePOST(jsonReq("/api/admin/invoices/x/issue", "POST"), { params })).status).toBe(403);
    nonAdmin();
    expect((await markPaidPOST(jsonReq("/api/admin/invoices/x/mark-paid", "POST"), { params })).status).toBe(403);
    nonAdmin();
    expect((await voidPOST(jsonReq("/api/admin/invoices/x/void", "POST"), { params })).status).toBe(403);
  });
});

// ─── VALIDATION ──────────────────────────────────────────────────────────────

describe("POST /api/admin/invoices — validation", () => {
  it("SEAT_BASED without seats/perSeat -> 400", async () => {
    const { seats, perSeat, ...rest } = validPayload();
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", rest));
    expect(res.status).toBe(400);
  });

  it("FLAT_MONTHLY without flatMonthly -> 400", async () => {
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", { ...validPayload(), structure: "FLAT_MONTHLY" }),
    );
    expect(res.status).toBe(400);
  });

  it("negative/zero/NaN seats -> 400", async () => {
    for (const seats of [0, -5, NaN]) {
      const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), seats }));
      expect(res.status).toBe(400);
    }
  });

  it("negative line-item unitAmount -> 400", async () => {
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", {
        ...validPayload(),
        lineItems: [{ title: "x", quantity: 1, unitAmount: -5 }],
      }),
    );
    expect(res.status).toBe(400);
  });

  it("dueDate before invoiceDate -> 400", async () => {
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", {
        ...validPayload(),
        invoiceDate: "2026-07-15T00:00:00.000Z",
        dueDate: "2026-07-01T00:00:00.000Z",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("invalid paymentMethods value -> 400", async () => {
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", { ...validPayload(), paymentMethods: ["BITCOIN"] }),
    );
    expect(res.status).toBe(400);
  });

  it("cross-structure fields are ignored, not rejected (documented choice)", async () => {
    const invoice = await createDraft({ flatMonthly: 999 });
    expect(invoice.flatMonthly).toBe(0); // structure is SEAT_BASED -> flatMonthly nulled -> toNum(null) = 0
    expect(invoice.seats).toBe(25);
  });

  it("brandId of a CREATOR user -> 404", async () => {
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), brandId: "creator-1" }));
    expect(res.status).toBe(404);
  });

  it("brandId that doesn't exist -> 404", async () => {
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), brandId: "no-such-user" }));
    expect(res.status).toBe(404);
  });

  it("invalid JSON body -> 400", async () => {
    const req = new NextRequest("http://localhost/api/admin/invoices", {
      method: "POST",
      body: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await createPOST(req);
    expect(res.status).toBe(400);
  });

  // ─── Decimal(12,2) overflow guard ─────────────────────────────────────────

  it("line-item unitAmount over the per-field cap -> 400, no write", async () => {
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", {
        ...validPayload(),
        lineItems: [{ title: "x", quantity: 1, unitAmount: 10_000_000 }],
      }),
    );
    expect(res.status).toBe(400);
    expect(mp.invoice.create).not.toHaveBeenCalled();
  });

  it("fields individually under-cap but whose computed total exceeds the guard -> 400, no write", async () => {
    // quantity=2000 and unitAmount=9_999_999 each pass the per-field zod
    // caps, but the product blows past the computed-total guard.
    const res = await createPOST(
      jsonReq("/api/admin/invoices", "POST", {
        ...validPayload(),
        seats: 2000,
        perSeat: 9_999_999,
        lineItems: [{ title: "x", quantity: 2000, unitAmount: 9_999_999 }],
      }),
    );
    expect(res.status).toBe(400);
    expect(mp.invoice.create).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/invoices/[id] — decimal overflow guard", () => {
  it("line-item unitAmount over the per-field cap -> 400, no write", async () => {
    const invoice = await createDraft();
    mp.invoice.update.mockClear();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", {
        ...validPayload(),
        lineItems: [{ title: "x", quantity: 1, unitAmount: 10_000_000 }],
      }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(400);
    expect(mp.invoice.update).not.toHaveBeenCalled();
  });

  it("fields individually under-cap but whose computed total exceeds the guard -> 400, no write", async () => {
    const invoice = await createDraft();
    mp.invoice.update.mockClear();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", {
        ...validPayload(),
        seats: 2000,
        perSeat: 9_999_999,
        lineItems: [{ title: "x", quantity: 2000, unitAmount: 9_999_999 }],
      }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(400);
    expect(mp.invoice.update).not.toHaveBeenCalled();
  });
});

// ─── TAMPER TEST — server-computed totals ──────────────────────────────────

describe("server-computed totals (tamper resistance)", () => {
  it("client-supplied total/subtotal fields are ignored; stored total is server-computed", async () => {
    const payload = {
      ...validPayload(),
      // The schema doesn't even declare these fields, but prove a client
      // that tries to smuggle them through has zero effect.
      total: 1,
      subtotal: 1,
    };
    const invoice = await createDraft(payload);
    expect(invoice.total).not.toBe(1);
    expect(invoice.total).toBe(1225); // 25 * 49
    expect(invoice.subtotal).toBe(1225);
  });
});

// ─── NUMBERING ───────────────────────────────────────────────────────────────

describe("invoice numbering", () => {
  it("two sequential creates increment NNNN", async () => {
    const first = await createDraft();
    const second = await createDraft();
    expect(first.invoiceNumber).toBe("RPL-2026-0001");
    expect(second.invoiceNumber).toBe("RPL-2026-0002");
  });

  it("year rollover (invoiceDate-based) starts a new sequence", async () => {
    await createDraft({ invoiceDate: "2025-12-31T00:00:00.000Z" });
    const nextYear = await createDraft({ invoiceDate: "2026-01-01T00:00:00.000Z" });
    expect(nextYear.invoiceNumber).toBe("RPL-2026-0001");
  });

  it("a simulated P2002 collision retries and lands on the NEXT number", async () => {
    // Simulate a concurrent winner: the first create() call throws P2002 AND,
    // as a side effect, plants the row that "won" the race — so the retry's
    // fresh findMany-based number allocation correctly skips past it.
    mp.invoice.create.mockImplementationOnce(async () => {
      store.invoices.set("inv-concurrent-winner", {
        id: "inv-concurrent-winner",
        invoiceNumber: "RPL-2026-0001",
        brandId: "brand-1",
        status: "DRAFT",
        structure: "SEAT_BASED",
        seats: 1,
        perSeat: new Prisma.Decimal(1),
        flatMonthly: null,
        currency: "USD",
        invoiceDate: new Date("2026-07-15T00:00:00.000Z"),
        dueDate: null,
        terms: "Due on receipt",
        periodLabel: null,
        subtotal: new Prisma.Decimal(1),
        tax: new Prisma.Decimal(0),
        total: new Prisma.Decimal(1),
        paymentMethods: ["PAYPAL", "WISE", "ACH", "WIRE"],
        notes: null,
        billToName: "Concurrent Winner",
        billToEmail: null,
        billToLine: null,
        coverNote: null,
        s3Path: null,
        issuanceAttemptId: null,
        createdBy: "admin-1",
        createdAt: new Date(),
        updatedAt: new Date(),
        issuedAt: null,
        paidAt: null,
      });
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed on invoiceNumber", {
        code: "P2002",
        clientVersion: "test",
      });
    });

    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", validPayload()));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.invoice.invoiceNumber).toBe("RPL-2026-0002");
    expect(mp.invoice.create).toHaveBeenCalledTimes(2);
  });

  it("PATCH cannot change invoiceNumber (field is not in the schema/payload contract)", async () => {
    const invoice = await createDraft();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", {
        ...validPayload(),
        invoiceNumber: "RPL-2026-9999",
      }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.invoiceNumber).toBe(invoice.invoiceNumber); // unchanged
  });
});

// ─── LIFECYCLE ───────────────────────────────────────────────────────────────

describe("lifecycle", () => {
  it("PATCH on an ISSUED invoice -> 409 and no write", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    mp.invoice.update.mockClear();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", { ...validPayload(), billToName: "Tampered" }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(409);
    expect(mp.invoice.update).not.toHaveBeenCalled();
  });

  it("DELETE on an ISSUED invoice -> 409", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await detailDELETE(jsonReq(`/api/admin/invoices/${invoice.id}`, "DELETE"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
  });

  it("issue() uploads to S3 EXACTLY ONCE at invoices/<id>.pdf and flips status", async () => {
    const invoice = await createDraft();
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("ISSUED");
    expect(body.invoice.issuedAt).not.toBeNull();
    expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
    expect(storageMock.uploadBuffer).toHaveBeenCalledWith(
      `invoices/${invoice.id}.pdf`,
      expect.any(Buffer),
      "application/pdf",
    );
  }, 15_000);

  it("issue() on a VOID invoice -> 409", async () => {
    const invoice = await createDraft();
    await voidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/void`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
  });

  it("issue() on a PAID invoice -> 409", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
  }, 15_000);

  it("mark-paid sets paidAt once; a second call 409s (not idempotent by design)", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const first = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.invoice.paidAt).not.toBeNull();

    const second = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(second.status).toBe(409);
  }, 15_000);

  it("mark-paid on a DRAFT invoice (not yet issued) -> 409", async () => {
    const invoice = await createDraft();
    const res = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
  });

  it("void on a PAID invoice -> 409; void on DRAFT/ISSUED succeeds", async () => {
    const draft = await createDraft();
    const draftVoid = await voidPOST(jsonReq(`/api/admin/invoices/${draft.id}/void`, "POST"), {
      params: Promise.resolve({ id: draft.id }),
    });
    expect(draftVoid.status).toBe(200);

    const paidFlow = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${paidFlow.id}/issue`, "POST"), {
      params: Promise.resolve({ id: paidFlow.id }),
    });
    await markPaidPOST(jsonReq(`/api/admin/invoices/${paidFlow.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: paidFlow.id }),
    });
    const voidPaid = await voidPOST(jsonReq(`/api/admin/invoices/${paidFlow.id}/void`, "POST"), {
      params: Promise.resolve({ id: paidFlow.id }),
    });
    expect(voidPaid.status).toBe(409);
  }, 15_000);

  it("pdf() on a VOID invoice -> 409", async () => {
    const invoice = await createDraft();
    await voidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/void`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
  });

  // The real resvg+pdf-lib render IS the work under test here (route wiring
  // produces real PDF bytes), so this test drops the default stub. A ~300dpi
  // two-page raster plus font-file writes can take tens of seconds under heavy
  // CPU/disk load, hence the 60 s timeout.
  it("pdf() on a DRAFT invoice renders on-demand and returns a PDF", async () => {
    defaultRenderStub.mockRestore();
    const invoice = await createDraft();
    const res = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toContain(invoice.invoiceNumber);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 4).toString("ascii")).toBe("%PDF");
    // ...and it came from the REAL renderer, not the default stub.
    expect(bytes.toString("latin1")).not.toContain("%PDF-1.4 stub");
  }, 60_000);

  it("pdf() on an ISSUED invoice serves the frozen S3 copy (downloadFile, not a fresh render)", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    storageMock.downloadFile.mockClear();
    const res = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    expect(storageMock.downloadFile).toHaveBeenCalledTimes(1);
    expect(storageMock.downloadFile).toHaveBeenCalledWith(`invoices/${invoice.id}.pdf`);
  }, 15_000);

  it("404 for a non-existent invoice on every [id] route", async () => {
    const params = Promise.resolve({ id: "does-not-exist" });
    expect((await detailGET(jsonReq("/api/admin/invoices/x", "GET"), { params })).status).toBe(404);
    expect((await detailPATCH(jsonReq("/api/admin/invoices/x", "PATCH", validPayload()), { params })).status).toBe(404);
    expect((await detailDELETE(jsonReq("/api/admin/invoices/x", "DELETE"), { params })).status).toBe(404);
    expect((await pdfGET(jsonReq("/api/admin/invoices/x/pdf", "GET"), { params })).status).toBe(404);
    expect((await issuePOST(jsonReq("/api/admin/invoices/x/issue", "POST"), { params })).status).toBe(404);
    expect((await markPaidPOST(jsonReq("/api/admin/invoices/x/mark-paid", "POST"), { params })).status).toBe(404);
    expect((await voidPOST(jsonReq("/api/admin/invoices/x/void", "POST"), { params })).status).toBe(404);
  });
});

// ─── CONCURRENCY (CAS) — double-submit / race on issue, mark-paid, void ────
//
// Two concurrent requests both read the invoice while it's still in the
// pre-transition status (both pass the assertX() guard), then race on the
// CAS. We simulate that race deterministically by overriding
// invoice.updateMany to resolve { count: 1 } for the first call and
// { count: 0 } for the second — exactly the "one winner, one loser" shape a
// real Postgres updateMany race produces — then fire both requests together.

describe("concurrency (CAS) — issue/mark-paid/void", () => {
  it("issue(): concurrent double-submit -> one 200, one 409, uploadBuffer called exactly once", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    // The new flow makes MULTIPLE CAS calls per request (DRAFT->ISSUING, then the
    // finalize ISSUING->ISSUED), so forcing raw updateMany counts no longer models
    // the race. Instead let the REAL store-backed DRAFT->ISSUING CAS pick the
    // winner: whichever request flips DRAFT->ISSUING first wins; the other's CAS
    // matches 0 rows (row no longer DRAFT) and 409s. The store state machine
    // guarantees exactly one DRAFT->ISSUING transition regardless of interleaving.
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    try {
      const [first, second] = await Promise.all([
        issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
          params: Promise.resolve({ id: invoice.id }),
        }),
        issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
          params: Promise.resolve({ id: invoice.id }),
        }),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([200, 409]);
      // uploadBuffer is only ever reached after WINNING the DRAFT->ISSUING CAS —
      // exactly-once here is the double-render/double-upload regression check.
      expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
      // The winner finalized the row to ISSUED with a frozen s3Path.
      const stored = store.invoices.get(invoice.id);
      expect(stored?.status).toBe("ISSUED");
      expect(stored?.s3Path).toBe(`invoices/${invoice.id}.pdf`);
    } finally {
      renderSpy.mockRestore();
    }
  }, 15_000);

  it("issue(): render/upload failure after winning the CAS reverts status back to DRAFT", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockRejectedValueOnce(new Error("S3 unavailable"));

    await expect(
      issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
    ).rejects.toThrow("S3 unavailable");

    // The won DRAFT->ISSUING CAS is compensated back to DRAFT (attempt-scoped),
    // clearing both the issuedAt and the attempt token.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.issuanceAttemptId).toBeNull();
  }, 15_000);

  it("mark-paid(): concurrent double-submit -> one 200, one 409", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    mp.invoice.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    const [first, second] = await Promise.all([
      markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
      markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
  }, 15_000);

  it("void(): concurrent double-submit -> one 200, one 409", async () => {
    const invoice = await createDraft();
    mp.invoice.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    const [first, second] = await Promise.all([
      voidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/void`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
      voidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/void`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
  });
});

// ─── PATCH / DELETE lifecycle CAS (immutability of ISSUED+ rows) ───────────
//
// Fix round: the PATCH/DELETE guards read status OUTSIDE any CAS, then their
// transaction mutated/deleted with NO status condition. A concurrent issue()
// flipping DRAFT->ISSUED between the read and the write could silently mutate
// (or delete + cascade-wipe) an immutable ISSUED invoice. The fix makes the
// PATCH tx CAS the DRAFT->DRAFT edit FIRST (line-item deleteMany only runs on
// count===1) and the DELETE a deleteMany({ where:{id,status:'DRAFT'} }).

describe("PATCH/DELETE lifecycle CAS", () => {
  it("T1: PATCH on an ISSUED invoice -> 409, invoice + line items byte-identical", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const beforeRes = await detailGET(jsonReq(`/api/admin/invoices/${invoice.id}`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const before = (await beforeRes.json()).invoice;

    mp.invoice.update.mockClear();
    mp.invoiceLineItem.deleteMany.mockClear();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", {
        ...validPayload(),
        billToName: "Tampered",
        lineItems: [{ title: "HACKED", quantity: 99, unitAmount: 1 }],
      }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(409);
    expect(mp.invoice.update).not.toHaveBeenCalled();
    expect(mp.invoiceLineItem.deleteMany).not.toHaveBeenCalled();

    const afterRes = await detailGET(jsonReq(`/api/admin/invoices/${invoice.id}`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const after = (await afterRes.json()).invoice;
    expect(after).toEqual(before);
  }, 20_000);

  it("T2: DELETE on ISSUED / VOID / PAID -> 409, row intact each time", async () => {
    // ISSUED
    const issued = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${issued.id}/issue`, "POST"), {
      params: Promise.resolve({ id: issued.id }),
    });
    let res = await detailDELETE(jsonReq(`/api/admin/invoices/${issued.id}`, "DELETE"), {
      params: Promise.resolve({ id: issued.id }),
    });
    expect(res.status).toBe(409);
    expect(store.invoices.has(issued.id)).toBe(true);

    // VOID
    const voided = await createDraft();
    await voidPOST(jsonReq(`/api/admin/invoices/${voided.id}/void`, "POST"), {
      params: Promise.resolve({ id: voided.id }),
    });
    res = await detailDELETE(jsonReq(`/api/admin/invoices/${voided.id}`, "DELETE"), {
      params: Promise.resolve({ id: voided.id }),
    });
    expect(res.status).toBe(409);
    expect(store.invoices.has(voided.id)).toBe(true);

    // PAID
    const paid = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${paid.id}/issue`, "POST"), {
      params: Promise.resolve({ id: paid.id }),
    });
    await markPaidPOST(jsonReq(`/api/admin/invoices/${paid.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: paid.id }),
    });
    res = await detailDELETE(jsonReq(`/api/admin/invoices/${paid.id}`, "DELETE"), {
      params: Promise.resolve({ id: paid.id }),
    });
    expect(res.status).toBe(409);
    expect(store.invoices.has(paid.id)).toBe(true);
  }, 30_000);

  it("T3: PATCH race — status flips DRAFT->ISSUED between pre-read and in-tx CAS -> 409, no destructive write", async () => {
    const invoice = await createDraft();
    // The pre-read still returns DRAFT (passes assertMutable), but the row is
    // actually ISSUED by the time the guarded CAS runs — we flip the real
    // store row to ISSUED as a side effect of the pre-read findUnique, so the
    // REAL mock updateMany({ status:'DRAFT' }) legitimately matches 0 rows.
    mp.invoice.findUnique.mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
      const row = store.invoices.get(where.id);
      if (!row) return null;
      const draftSnapshot = { ...row, status: "DRAFT" as const };
      store.invoices.set(where.id, { ...row, status: "ISSUED" }); // concurrent issue() lands
      return draftSnapshot;
    });
    mp.invoiceLineItem.deleteMany.mockClear();
    mp.invoice.update.mockClear();

    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", { ...validPayload(), billToName: "Racer" }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(409);
    // The destructive line-item deleteMany must NEVER run when the CAS lost.
    expect(mp.invoiceLineItem.deleteMany).not.toHaveBeenCalled();
    expect(mp.invoice.update).not.toHaveBeenCalled();
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUED"); // untouched by the lost race
    expect(stored?.billToName).toBe(validPayload().billToName);
  });

  it("T5: DELETE race — status flips DRAFT->ISSUED between pre-read and CAS deleteMany -> 409, row + line items survive", async () => {
    const invoice = await createDraft();
    const lineItemsBefore = [...store.lineItems.values()].filter((li) => li.invoiceId === invoice.id);
    expect(lineItemsBefore.length).toBeGreaterThan(0); // guard: the row really has line items to protect

    // The DELETE pre-read still returns DRAFT (passes assertMutable), but the
    // row is actually ISSUED by the time the guarded CAS deleteMany runs — we
    // flip the real store row to ISSUED as a side effect of the pre-read
    // findUnique, so the REAL mock deleteMany({ id, status:'DRAFT' }) matches 0.
    mp.invoice.findUnique.mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
      const row = store.invoices.get(where.id);
      if (!row) return null;
      const draftSnapshot = { ...row, status: "DRAFT" as const };
      store.invoices.set(where.id, { ...row, status: "ISSUED" }); // concurrent issue() lands
      return draftSnapshot;
    });
    mp.invoice.deleteMany.mockClear();
    mp.invoiceLineItem.deleteMany.mockClear();

    const res = await detailDELETE(jsonReq(`/api/admin/invoices/${invoice.id}`, "DELETE"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);

    // The status-guarded CAS ran but matched nothing destructive: the row is
    // still present as ISSUED and none of its line items were cascade-wiped.
    expect(mp.invoice.deleteMany).toHaveBeenCalledTimes(1);
    expect(mp.invoiceLineItem.deleteMany).not.toHaveBeenCalled();
    const stored = store.invoices.get(invoice.id);
    expect(stored).toBeDefined();
    expect(stored?.status).toBe("ISSUED"); // untouched by the lost race
    const lineItemsAfter = [...store.lineItems.values()].filter((li) => li.invoiceId === invoice.id);
    expect(lineItemsAfter).toEqual(lineItemsBefore); // intact, nothing removed
  });

  it("T6: normal PATCH on a DRAFT updates fields + replaces line items (200)", async () => {
    const invoice = await createDraft();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", {
        ...validPayload(),
        billToName: "Renamed Co",
        lineItems: [{ title: "New Item", quantity: 2, unitAmount: 100 }],
      }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("DRAFT");
    expect(body.invoice.billToName).toBe("Renamed Co");
    expect(body.invoice.lineItems).toHaveLength(1);
    expect(body.invoice.lineItems[0].title).toBe("New Item");
    expect(body.invoice.total).toBe(200); // 2 * 100, server-computed
  });

  it("T6: DELETE on a DRAFT invoice succeeds (200) and removes the row + line items", async () => {
    const invoice = await createDraft();
    const res = await detailDELETE(jsonReq(`/api/admin/invoices/${invoice.id}`, "DELETE"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(store.invoices.has(invoice.id)).toBe(false);
    expect([...store.lineItems.values()].filter((li) => li.invoiceId === invoice.id)).toHaveLength(0);
  });
});

// ─── issue() revert CAS (don't resurrect a VOIDED/PAID invoice) ─────────────

describe("issue() render/upload revert CAS", () => {
  it("T4: issue() render/upload fails while a concurrent void() won -> revert no-ops, stays VOID", async () => {
    const invoice = await createDraft();
    // issue() wins its DRAFT->ISSUING CAS via the real mock. Simulate a
    // concurrent void() landing DURING the render/upload window by flipping
    // the store row to VOID as a side effect of the failing upload.
    storageMock.uploadBuffer.mockImplementationOnce(async () => {
      const row = store.invoices.get(invoice.id);
      store.invoices.set(invoice.id, { ...row!, status: "VOID" });
      throw new Error("S3 unavailable");
    });

    await expect(
      issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
    ).rejects.toThrow("S3 unavailable");

    const stored = store.invoices.get(invoice.id);
    // Revert CAS scoped to {status:'ISSUING', issuanceAttemptId} matched 0 rows ->
    // the void survives; the invoice must NOT be resurrected into an editable DRAFT.
    expect(stored?.status).toBe("VOID");
    expect(stored?.issuedAt).not.toBeNull(); // revert never ran -> issuedAt untouched
    expect(stored?.paidAt).toBeNull();
  }, 20_000);

  it("T5: issue() render/upload fails with NO concurrent transition -> reverts ISSUING->DRAFT, issuedAt null", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockRejectedValueOnce(new Error("S3 down"));

    await expect(
      issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      }),
    ).rejects.toThrow("S3 down");

    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.s3Path).toBeNull();
    expect(stored?.issuanceAttemptId).toBeNull();
  }, 20_000);
});

// ─── ROUND 3 (billing seam): authoritative snapshot + revert/s3Path CAS ─────
//
// Codex ultra cross-engine review found three defects the Claude verifier
// panel missed, all confirmed against the code:
//  O3-1  the render/upload catch reverted THEN threw — if the revert itself
//        rejected, the caller saw the revert error, masking the root cause.
//  O3-2  the PDF was rendered from the pre-CAS :37 snapshot, so a PATCH that
//        committed between the read and the CAS left the frozen S3 PDF
//        permanently disagreeing with the immutable DB invoice.
//  O3-3  the post-upload s3Path write was CAS'd to ISSUED only, so a
//        mark-paid() landing during upload dropped the frozen PDF path and a
//        PAID (immutable money) invoice was left re-rendering on demand.

describe("issue() round-3 billing hardening", () => {
  it("T-A [O3-1]: render/upload fails AND every bounded revert retry rejects -> ORIGINAL error surfaces (not the revert error), exhaustion logged once", async () => {
    const invoice = await createDraft();
    const errA = new Error("upload failed (ORIGINAL root cause)");
    const errB = new Error("revert DB blip (must NOT surface)");
    // Render runs for real; the UPLOAD rejects with the original error.
    storageMock.uploadBuffer.mockRejectedValueOnce(errA);
    // CAS DRAFT->ISSUING wins (count 1); every bounded revert retry then rejects,
    // so the compensating revert exhausts its attempts and logs once (round-4
    // R4-2 semantics: a single revert failure now self-heals via retry, so we
    // exhaust ALL attempts to prove the failure is still recorded, not swallowed).
    mp.invoice.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(errB)
      .mockRejectedValueOnce(errB)
      .mockRejectedValueOnce(errB);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    let caught: unknown;
    try {
      await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
    } catch (e) {
      caught = e;
    }
    // Capture the log state BEFORE restoring — mockRestore() clears call history.
    const exhaustionLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" && args[0].includes("revert") && args[0].includes("exhausted"),
    );
    errSpy.mockRestore();

    // The caller must receive the ORIGINAL render/upload error by identity —
    // never the revert error.
    expect(caught).toBe(errA);
    expect(caught).not.toBe(errB);
    // The revert failure was recorded (not silently swallowed): ONE structured
    // exhaustion log carrying the invoice id + both the original and the final
    // revert error, so an operator can reconcile the stuck row by hand.
    expect(exhaustionLog).toBeDefined();
    const payload = exhaustionLog![1] as {
      invoiceId: string;
      originalError: unknown;
      finalRevertError: unknown;
    };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.originalError).toBe(errA);
    expect(payload.finalRevertError).toBe(errB);
  }, 20_000);

  it("T-B [O3-2]: a PATCH commits between the pre-read and the CAS -> the PDF is rendered from the POST-CAS snapshot, not the stale one", async () => {
    const invoice = await createDraft();
    // Pre-read returns the DRAFT S1 snapshot, but a concurrent PATCH lands as a
    // side effect: mutate the store row's billToName + line item (still DRAFT,
    // so issue's DRAFT->ISSUED CAS still wins) so the post-CAS re-read is S2.
    mp.invoice.findUnique.mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
      const row = store.invoices.get(where.id);
      if (!row) return null;
      const s1 = withLineItems(row); // pre-CAS snapshot, still "Creator Catalyst"
      store.invoices.set(where.id, { ...row, billToName: "PATCHED Co" });
      for (const [liId, li] of store.lineItems) {
        if (li.invoiceId === where.id) {
          store.lineItems.set(liId, { ...li, title: "PATCHED Item" });
        }
      }
      return s1;
    });
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));

    try {
      const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
      expect(res.status).toBe(200);
      expect(renderSpy).toHaveBeenCalledTimes(1);
      const rendered = renderSpy.mock.calls[0][0];
      // S2 (post-PATCH), NOT S1 — a stale-snapshot render would show the
      // original validPayload() values.
      expect(rendered.billToName).toBe("PATCHED Co");
      expect(rendered.billToName).not.toBe(validPayload().billToName);
      expect(rendered.lineItems[0].title).toBe("PATCHED Item");
    } finally {
      renderSpy.mockRestore();
    }
  }, 20_000);

  it("T-C [O3-3, adapted]: PAID is unreachable during an in-flight issuance -> mark-paid on ISSUING 409s; PAID is only ever reached AFTER a frozen s3Path exists", async () => {
    // Old machine flipped DRAFT->ISSUED (s3Path null) BEFORE upload, so mark-paid
    // could land during the upload window and the s3Path write had to tolerate a
    // PAID row. New machine: the upload window is spent in ISSUING (s3Path null),
    // which mark-paid REFUSES — so PAID (money document) is only reachable after
    // the finalize CAS wrote the frozen path. The invariant "PAID => s3Path" holds
    // by construction, not by a tolerant post-upload CAS.
    const invoice = await createDraft();
    // Force the row into the in-flight ISSUING state (as during render/upload).
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUING",
      issuedAt: new Date(),
      issuanceAttemptId: "attempt-inflight",
      s3Path: null,
    });
    const res = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(String(body.error).toLowerCase()).toContain("issuing");
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUING"); // never advanced to PAID
    expect(stored?.paidAt).toBeNull();
  }, 20_000);

  it("T-C [O3-3, adapted; F3]: void() lands during upload (ISSUING->VOID) -> finalize no-ops, s3Path stays null, 409 with the authoritative void row (NOT 200)", async () => {
    const invoice = await createDraft();
    // Upload succeeds, but a concurrent void() flips ISSUING->VOID during upload.
    storageMock.uploadBuffer.mockImplementationOnce(async () => {
      const row = store.invoices.get(invoice.id);
      store.invoices.set(invoice.id, { ...row!, status: "VOID" });
      return undefined;
    });

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    // Finalize CAS {status:ISSUING, attemptId} matched 0 rows (row is VOID); the
    // settled re-read shows VOID. F3: a 2xx would tell the client issuance SUCCEEDED
    // (AdminInvoicesTab keys on res.ok) — return 409 with the authoritative VOID
    // invoice instead so the client reconciles its row, never resurrecting it.
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.invoice.status).toBe("VOID");

    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("VOID");
    // The finalize never wrote s3Path onto the VOID row — a voided invoice's PDF
    // is never served, so the uploaded object is orphaned (harmless).
    expect(stored?.s3Path).toBeNull();
    // The settling reconcile took the id-only FOR UPDATE lock before branching.
    expect(mp.$queryRaw).toHaveBeenCalled();
  }, 20_000);

  it("T-D regression: no-race revert still reverts ISSUED->DRAFT and surfaces the original error", async () => {
    const invoice = await createDraft();
    const errOrig = new Error("S3 down (no concurrent transition)");
    storageMock.uploadBuffer.mockRejectedValueOnce(errOrig);

    let caught: unknown;
    try {
      await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(errOrig);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT"); // reverted
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.s3Path).toBeNull();
  }, 20_000);

  it("T-D regression: happy path (no race) -> 200, status ISSUED, s3Path recorded", async () => {
    const invoice = await createDraft();
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("ISSUED");
    expect(body.invoice.s3Path).toBe(`invoices/${invoice.id}.pdf`);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUED");
    expect(stored?.s3Path).toBe(`invoices/${invoice.id}.pdf`);
  }, 20_000);
});

// ─── ROUND 4 (billing seam): atomic CAS+re-read tx + bounded revert retries ──
//
// Codex re-gate 2 confirmed round-3's three races CLOSED but rated HIGH a
// failure-atomicity defect: the DRAFT->ISSUED CAS committed BEFORE an
// authoritative re-read that sat OUTSIDE any transaction, so a missing/rejected
// re-read left the row permanently ISSUED with s3Path null and NO revert —
// later issue attempts then 409 while pdf() silently re-rendered the "frozen"
// document.
//  R4-1  CAS + re-read now run in ONE tx; a missing/rejected re-read throws
//        inside the tx so the CAS rolls back and the row stays DRAFT.
//  R4-2  the compensating revert is bounded-retried (each still CAS'd to
//        status:"ISSUED"); on exhaustion ONE structured console.error is
//        emitted and the ORIGINAL render/upload error is rethrown.

describe("issue() round-4: atomic CAS+re-read rollback (R4-1)", () => {
  it("R4-1 (1): re-read returns null INSIDE the tx -> CAS rolls back, row stays DRAFT, no upload, 500", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    // findUnique #1 = pre-read (real DRAFT, passes assertIssuable);
    // findUnique #2 = the in-tx authoritative re-read -> null.
    mp.invoice.findUnique
      .mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
        const row = store.invoices.get(where.id);
        return row ? withLineItems(row) : null;
      })
      .mockImplementationOnce(async () => null);

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });

    expect(res.status).toBe(500);
    // The winning DRAFT->ISSUED CAS was rolled back WITH the tx: DRAFT again.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.s3Path).toBeNull();
    // Never reached render/upload — no phantom-snapshot PDF was frozen.
    expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
  }, 20_000);

  it("R4-1 (2): re-read REJECTS (transient DB error) INSIDE the tx -> same rollback, row stays DRAFT, no upload, 500", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    const dbErr = new Error("transient DB read failure");
    mp.invoice.findUnique
      .mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
        const row = store.invoices.get(where.id);
        return row ? withLineItems(row) : null;
      })
      .mockImplementationOnce(async () => {
        throw dbErr;
      });

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });

    expect(res.status).toBe(500);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.s3Path).toBeNull();
    expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
  }, 20_000);
});

describe("issue() round-4: bounded compensating-revert retries (R4-2)", () => {
  it("R4-2 (3): revert succeeds on retry 2 -> row back to DRAFT, ORIGINAL error surfaced", async () => {
    const invoice = await createDraft();
    const errOrig = new Error("S3 down (original root cause)");
    const revertBlip = new Error("revert DB blip #1 (transient)");
    // Stub the render so the test exercises the revert loop, not resvg/pdf-lib.
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    storageMock.uploadBuffer.mockRejectedValueOnce(errOrig);
    // updateMany: #1 CAS (REAL -> row genuinely flips DRAFT->ISSUED), #2 revert
    // attempt 1 (reject), #3 revert attempt 2 (REAL -> genuinely reverts to
    // DRAFT). Delegating to the real impl is what makes the store assertions
    // below meaningful (the row truly became ISSUED and was truly reverted).
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    mp.invoice.updateMany
      .mockImplementationOnce((...args) => baseUpdateMany(...args))
      .mockImplementationOnce(async () => {
        throw revertBlip;
      })
      .mockImplementationOnce((...args) => baseUpdateMany!(...args));

    let caught: unknown;
    try {
      await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
    } catch (e) {
      caught = e;
    }
    renderSpy.mockRestore();

    expect(caught).toBe(errOrig); // ORIGINAL error, never the revert blip
    expect(caught).not.toBe(revertBlip);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT"); // retry 2 genuinely reverted it
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.s3Path).toBeNull();
    expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("R4-2 (4): revert exhausts ALL retries -> ORIGINAL error still surfaced, ONE structured exhaustion log", async () => {
    const invoice = await createDraft();
    const errOrig = new Error("S3 down (original root cause)");
    const r1 = new Error("revert blip 1");
    const r2 = new Error("revert blip 2");
    const r3 = new Error("revert blip 3 (final)");
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    storageMock.uploadBuffer.mockRejectedValueOnce(errOrig);
    // #1 CAS (REAL -> ISSUED); #2..#4 every revert attempt rejects.
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    mp.invoice.updateMany
      .mockImplementationOnce((...args) => baseUpdateMany(...args))
      .mockImplementationOnce(async () => {
        throw r1;
      })
      .mockImplementationOnce(async () => {
        throw r2;
      })
      .mockImplementationOnce(async () => {
        throw r3;
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    let caught: unknown;
    try {
      await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
    } catch (e) {
      caught = e;
    }
    const exhaustionLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" && args[0].includes("revert") && args[0].includes("exhausted"),
    );
    const logCount = errSpy.mock.calls.length;
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(caught).toBe(errOrig); // ORIGINAL error still surfaced after exhaustion
    // Exactly ONE structured exhaustion log carrying id + both errors.
    expect(logCount).toBe(1);
    expect(exhaustionLog).toBeDefined();
    const payload = exhaustionLog![1] as {
      invoiceId: string;
      originalError: unknown;
      finalRevertError: unknown;
    };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.originalError).toBe(errOrig);
    expect(payload.finalRevertError).toBe(r3); // the LAST revert error
    // The revert never succeeded -> the row is stuck ISSUING; an operator must
    // reconcile it (there is deliberately no auto-reconciliation infra).
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUING");
    expect(stored?.issuedAt).not.toBeNull();
    expect(stored?.issuanceAttemptId).not.toBeNull();
    expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
  }, 20_000);
});

// ─── ROUND 5 (billing seam): attempt-scoped revert + tx-failure logging ─────
//
// Codex re-gate 3 confirmed round-4's two findings CLOSED and raised two more.
// Round 6 re-expresses R5-1's fix on the new attempt-token machine (F4): scoping
// a revert on a TIMESTAMP(3) issuedAt is not collision-proof, so every revert /
// finalize CAS is now scoped on the per-attempt issuanceAttemptId instead.
//  R5-1  the compensating revert must ONLY undo THIS request's own issuance. If a
//        revert attempt COMMITS but the client sees an ambiguous connection
//        failure and retries, a concurrent request that re-issues the now-DRAFT
//        row during the backoff — even in the SAME millisecond — must NOT be
//        reverted by the NEXT retry. The per-attempt token discriminates where a
//        same-millisecond issuedAt cannot.
//  R5-2  the CAS+re-read tx catch swallowed EVERY database cause behind a
//        misleading "Invoice not found after issue" 500 with NO server log. Fix:
//        log the real cause once ({ invoiceId, error }) + return a generic 500.

describe("issue() round-5/6: attempt-scoped compensating revert (R5-1)", () => {
  it("R5-1: revert commits under an ambiguous error + a SAME-MILLISECOND concurrent re-issue (different attempt token) lands during backoff -> the retry does NOT revert the FOREIGN issuance (count 0, terminal, no 3rd attempt)", async () => {
    const invoice = await createDraft();
    const errOrig = new Error("S3 down (original root cause)");
    // Stub the render so the test exercises the revert loop, not resvg/pdf-lib.
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    storageMock.uploadBuffer.mockRejectedValueOnce(errOrig);

    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    const foreignAttemptId = "foreign-attempt-uuid";
    mp.invoice.updateMany
      // #1 CAS DRAFT->ISSUING (REAL): row genuinely flips, attemptId = OUR uuid X,
      // issuedAt = T.
      .mockImplementationOnce((...args) => baseUpdateMany(...args))
      // #2 revert attempt 1: the DB commit LANDS (row -> DRAFT) but the client
      // observes an ambiguous connection failure. During the backoff a concurrent
      // issue() re-issues the now-DRAFT row in the SAME millisecond T but with a
      // DIFFERENT attempt token Y, then this attempt rejects so the route retries.
      // Crucially issuedAt is UNCHANGED (still T) — only the token differs, which
      // is exactly what a timestamp-scoped revert could not tell apart.
      .mockImplementationOnce(async () => {
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, {
          ...row,
          status: "ISSUING",
          issuanceAttemptId: foreignAttemptId, // Y !== X; issuedAt (T) unchanged
        });
        throw new Error("ambiguous connection failure (revert may have committed)");
      })
      // #3 revert attempt 2 (REAL): predicate { status:"ISSUING", attemptId: X }.
      // The row is ISSUING but its token is now Y -> count 0 -> terminal.
      .mockImplementationOnce((...args) => baseUpdateMany(...args));

    let caught: unknown;
    try {
      await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
    } catch (e) {
      caught = e;
    }
    renderSpy.mockRestore();

    // The ORIGINAL render/upload error surfaces (never the revert blip).
    expect(caught).toBe(errOrig);
    // The FOREIGN re-issuance is untouched: still ISSUING, still carrying Y — the
    // attempt-scoped predicate refused to clobber someone else's issuance even in
    // the same millisecond.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUING");
    expect(stored?.issuanceAttemptId).toBe(foreignAttemptId);
    // Exactly CAS + 2 revert attempts: the count-0 resolve on attempt 2 is
    // terminal, so NO third revert attempt fired.
    expect(mp.invoice.updateMany).toHaveBeenCalledTimes(3);
  }, 20_000);
});

describe("issue() round-5: CAS+re-read tx-failure logging (R5-2)", () => {
  it("R5-2: the CAS+re-read tx REJECTS -> exactly ONE structured error log ({ invoiceId, error }) + a generic 500 ('Failed to issue invoice')", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    const dbErr = new Error("connection reset committing the issue tx");
    // findUnique #1 = pre-read (real DRAFT, passes assertIssuable);
    // findUnique #2 = the in-tx authoritative re-read -> rejects with a DB error,
    // which propagates out of $transaction so the CAS rolls back (row stays DRAFT).
    mp.invoice.findUnique
      .mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
        const row = store.invoices.get(where.id);
        return row ? withLineItems(row) : null;
      })
      .mockImplementationOnce(async () => {
        throw dbErr;
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });

    // Snapshot log state BEFORE restore (mockRestore clears call history).
    const logCalls = [...errSpy.mock.calls];
    errSpy.mockRestore();

    expect(res.status).toBe(500);
    const body = await res.json();
    // Generic message — NOT the old misleading "Invoice not found after issue".
    expect(body.error).toBe("Failed to issue invoice");
    // Exactly ONE structured log carrying the invoice id + the underlying cause.
    expect(logCalls).toHaveLength(1);
    expect(typeof logCalls[0][0]).toBe("string");
    const payload = logCalls[0][1] as { invoiceId: string; error: unknown };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.error).toBe(dbErr);
    // The tx rolled back: row still DRAFT, no render/upload ran.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
  }, 20_000);
});

// ─── ROUND 6 (billing seam): explicit ISSUING state machine ─────────────────
//
// Codex's merge gate confirmed rounds 1-5 closed their targets but found the
// structural root cause: the old machine exposed status=ISSUED (issuedAt set)
// BEFORE render/upload/s3Path finalization, and compensation INFERRED state from
// the issuedAt timestamp instead of OWNING it. Round 6 introduces a transient
// ISSUING state + a per-attempt issuanceAttemptId ownership token:
//   DRAFT --(CAS, mint token)--> ISSUING --render/upload--> ISSUED (s3Path written)
// closing F1 (ambiguous-commit reconcile, not assume-rollback), F2 (mark-paid
// requires a frozen s3Path), F3 (bounded-retried finalize; stuck row stays
// ISSUING, repairable), F4 (attempt-token scoping is collision-proof).

describe("issue() round-6: ISSUING state machine", () => {
  it("test1 [mutation-a]: the finalize CAS is scoped to OUR attempt token — a same-millisecond foreign issuance (different uuid) is NOT finalized by us", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    // Upload succeeds, but during the window a foreign issuance supersedes ours:
    // the row stays ISSUING with the SAME issuedAt millisecond but a DIFFERENT
    // attempt token. Our finalize {status:ISSUING, attemptId:OURS} must match 0 —
    // a timestamp-scoped finalize could NOT tell the two attempts apart.
    storageMock.uploadBuffer.mockImplementationOnce(async () => {
      const row = store.invoices.get(invoice.id)!;
      store.invoices.set(invoice.id, { ...row, status: "ISSUING", issuanceAttemptId: "foreign-uuid" });
      return undefined;
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    errSpy.mockRestore();
    renderSpy.mockRestore();

    // We refused the foreign issuance: 500, and did NOT write ISSUED / s3Path onto
    // someone else's in-flight row.
    expect(res.status).toBe(500);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUING");
    expect(stored?.issuanceAttemptId).toBe("foreign-uuid");
    expect(stored?.s3Path).toBeNull();
  }, 20_000);

  it("test2 [mutation-b]: START tx commits but $transaction rejects (ambiguous) -> reconcile finds OUR ISSUING row and reverts it to DRAFT (not stuck), 500, no upload", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    const ambiguousErr = new Error("connection reset after commit (ambiguous)");
    // Model a commit-lost: the tx body APPLIES (the DRAFT->ISSUING CAS flips the
    // store, mirroring a landed commit) but the outer $transaction REJECTS — the
    // client cannot tell whether the commit persisted. The mock must NOT roll the
    // store back (that models the commit actually landing).
    mp.$transaction.mockImplementationOnce(async (cb: (tx: unknown) => Promise<unknown>) => {
      await cb(prisma); // apply the CAS to the store (commit lands)
      throw ambiguousErr; // ...but the client observes a rejection anyway
    });

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });

    expect(res.status).toBe(500);
    // Reconcile re-read found OUR ISSUING row (our attempt token) and reverted it
    // — the row must NOT be left stuck ISSUING behind an ambiguous 500.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("DRAFT");
    expect(stored?.issuedAt).toBeNull();
    expect(stored?.issuanceAttemptId).toBeNull();
    expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
  }, 20_000);

  it("test3 [mutation-c]: mark-paid CAS refuses an ISSUED row whose s3Path is null — PAID requires a frozen path", async () => {
    const invoice = await createDraft();
    // Real store row: ISSUED but s3Path NULL (a finalize-incomplete row).
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUED",
      s3Path: null,
      issuedAt: new Date(),
    });
    // Pre-read reports a STALE non-null s3Path so the request passes
    // assertMarkPayable and REACHES the CAS — which must still refuse (its
    // s3Path:{not:null} predicate), never recording payment against a row with no
    // frozen money document.
    mp.invoice.findUnique.mockImplementationOnce(async ({ where }: { where: { id: string } }) => {
      const row = store.invoices.get(where.id)!;
      return { id: row.id, status: row.status, s3Path: `invoices/${row.id}.pdf` };
    });
    const res = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUED"); // NOT PAID — the CAS refused
    expect(stored?.paidAt).toBeNull();
  }, 20_000);

  it("test3b: mark-paid on an in-flight ISSUING invoice -> 409 'still issuing', never PAID", async () => {
    const invoice = await createDraft();
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUING",
      issuedAt: new Date(),
      issuanceAttemptId: "attempt-x",
      s3Path: null,
    });
    const res = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    expect(String((await res.json()).error).toLowerCase()).toContain("issuing");
    expect(store.invoices.get(invoice.id)?.status).toBe("ISSUING");
  });

  it("test4 [F3]: finalize write fails every retry after a successful upload -> row stuck ISSUING (s3Path null), structured log, pdf route 409 incomplete (never a render)", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    // updateMany #1 = START CAS (real -> ISSUING); upload succeeds; every finalize
    // attempt (#2..#4) rejects.
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    mp.invoice.updateMany
      .mockImplementationOnce((...args) => baseUpdateMany(...args))
      .mockImplementationOnce(async () => {
        throw new Error("finalize blip 1");
      })
      .mockImplementationOnce(async () => {
        throw new Error("finalize blip 2");
      })
      .mockImplementationOnce(async () => {
        throw new Error("finalize blip 3");
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const finalizeLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" && args[0].includes("finalize") && args[0].includes("exhausted"),
    );
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(res.status).toBe(500);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUING"); // stuck, explicitly repairable
    expect(stored?.s3Path).toBeNull(); // finalize never wrote it
    expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
    // The exhaustion log carries what an operator needs to reconcile by hand.
    expect(finalizeLog).toBeDefined();
    const payload = finalizeLog![1] as { invoiceId: string; attemptId: string; s3Path: string };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.s3Path).toBe(`invoices/${invoice.id}.pdf`);

    // The pdf route must NOT silently re-render the supposedly-frozen document.
    const renderSpy2 = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF"));
    storageMock.downloadFile.mockClear();
    const pdfRes = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    renderSpy2.mockRestore();
    expect(pdfRes.status).toBe(409);
    expect(renderSpy2).not.toHaveBeenCalled();
    expect(storageMock.downloadFile).not.toHaveBeenCalled();
  }, 20_000);

  it("test5: pdf on an in-flight ISSUING invoice -> 409 issuance incomplete, no render, no download", async () => {
    const invoice = await createDraft();
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUING",
      issuedAt: new Date(),
      issuanceAttemptId: "attempt-x",
      s3Path: null,
    });
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF"));
    storageMock.downloadFile.mockClear();
    const res = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    renderSpy.mockRestore();
    expect(res.status).toBe(409);
    expect(String((await res.json()).error).toLowerCase()).toContain("incomplete");
    expect(renderSpy).not.toHaveBeenCalled();
    expect(storageMock.downloadFile).not.toHaveBeenCalled();
  });

  it("test5b: pdf on a stuck ISSUED row with s3Path null -> 409 (never silently re-renders a 'frozen' invoice)", async () => {
    const invoice = await createDraft();
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUED",
      s3Path: null,
      issuedAt: new Date(),
    });
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF"));
    const res = await pdfGET(jsonReq(`/api/admin/invoices/${invoice.id}/pdf`, "GET"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    renderSpy.mockRestore();
    expect(res.status).toBe(409);
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("test6: DELETE and PATCH both reject an ISSUING invoice (409), row untouched", async () => {
    const invoice = await createDraft();
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUING",
      issuedAt: new Date(),
      issuanceAttemptId: "attempt-x",
    });
    mp.invoice.deleteMany.mockClear();
    mp.invoiceLineItem.deleteMany.mockClear();

    const del = await detailDELETE(jsonReq(`/api/admin/invoices/${invoice.id}`, "DELETE"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(del.status).toBe(409);
    expect(store.invoices.has(invoice.id)).toBe(true);
    // assertMutable 409s before any destructive CAS runs.
    expect(mp.invoice.deleteMany).not.toHaveBeenCalled();

    const patch = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", { ...validPayload(), billToName: "Tampered" }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(patch.status).toBe(409);
    expect(mp.invoiceLineItem.deleteMany).not.toHaveBeenCalled();
    const stored = store.invoices.get(invoice.id);
    expect(stored?.billToName).toBe(validPayload().billToName); // untouched
    expect(stored?.status).toBe("ISSUING");
  });

  it("test7: full lifecycle DRAFT -> ISSUING -> ISSUED -> PAID with exact side effects", async () => {
    const invoice = await createDraft();
    expect(store.invoices.get(invoice.id)?.status).toBe("DRAFT");
    expect(store.invoices.get(invoice.id)?.issuanceAttemptId).toBeNull();
    storageMock.uploadBuffer.mockClear();

    // DRAFT -> ISSUED (through the transient ISSUING state; the response reflects
    // the finalized ISSUED row).
    const issued = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(issued.status).toBe(200);
    const issuedBody = await issued.json();
    expect(issuedBody.invoice.status).toBe("ISSUED");
    expect(issuedBody.invoice.s3Path).toBe(`invoices/${invoice.id}.pdf`);
    expect(issuedBody.invoice.issuedAt).not.toBeNull();
    const afterIssue = store.invoices.get(invoice.id);
    expect(afterIssue?.status).toBe("ISSUED");
    expect(afterIssue?.s3Path).toBe(`invoices/${invoice.id}.pdf`);
    expect(afterIssue?.issuanceAttemptId).not.toBeNull(); // token retained on the ISSUED row (audit)
    expect(storageMock.uploadBuffer).toHaveBeenCalledTimes(1);
    expect(storageMock.uploadBuffer).toHaveBeenCalledWith(
      `invoices/${invoice.id}.pdf`,
      expect.any(Buffer),
      "application/pdf",
    );

    // ISSUED -> PAID (only reachable now that a frozen s3Path exists).
    const paid = await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(paid.status).toBe(200);
    const paidBody = await paid.json();
    expect(paidBody.invoice.status).toBe("PAID");
    expect(paidBody.invoice.paidAt).not.toBeNull();
    expect(paidBody.invoice.s3Path).toBe(`invoices/${invoice.id}.pdf`); // PAID keeps the frozen PDF
    expect(store.invoices.get(invoice.id)?.status).toBe("PAID");
  }, 25_000);
});

// ─── ROUND 7 (billing seam): reconciliation polish ─────────────────────────
//
// Codex final2 confirmed rounds 1-6 closed their targets and found three MED/
// trivial reconciliation gaps:
//  R7-1  reconcileAmbiguousStart READ before writing; under READ COMMITTED a plain
//        read does not wait for a still-committing start writer, so a DRAFT read was
//        not proof of rollback and the row could be left stuck ISSUING. Fix: perform
//        the token-scoped ISSUING->DRAFT revert (a WRITE, which blocks on the row
//        lock) FIRST and branch on its count; only re-read after it settles.
//  R7-2  finalize declared exhaustion (and the count-0 acceptance) without a shared,
//        ownership-confirming re-read: (a) the final rejected CAS may have committed
//        (false 500), and (b) acceptance took ISSUED-only + s3Path without confirming
//        our attemptId (a racing mark-paid -> false 500; a foreign issuance at our
//        path -> false success). Fix: ONE shared reconciler, accepting ISSUED **or
//        PAID** under our token+path, VOID as authoritative loss, and rejecting a
//        foreign token at our path.
//  R7-3  the lost-start-CAS 409 said 'already issued' while the winner may still be
//        ISSUING. Fix: 'no longer a draft (issuance in progress or complete)'.

describe("issue() round-8: ambiguous-start reconcile settles under a FOR UPDATE lock (F1)", () => {
  it("F1: the start CAS commits under an ambiguous rejection -> the reconciler takes the id-only FOR UPDATE lock BEFORE the revert write, sees the SETTLED ISSUING+our-token row, and reverts it to DRAFT, 500, no upload", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    const ambiguousErr = new Error("connection reset after commit (ambiguous)");

    // The competing DRAFT->ISSUING writer's commit LANDS (apply the real CAS to the
    // store, carrying OUR minted token) but the client observes a rejection anyway.
    // The mock must NOT roll the store back — that models the commit persisting.
    mp.$transaction.mockImplementationOnce(async (cb: (tx: unknown) => Promise<unknown>) => {
      await cb(prisma);
      throw ambiguousErr;
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
      expect(res.status).toBe(500);
      const stored = store.invoices.get(invoice.id);
      expect(stored?.status).toBe("DRAFT");
      expect(stored?.issuedAt).toBeNull();
      expect(stored?.issuanceAttemptId).toBeNull();
      expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
      // MUTATION SMOKE (a): the id-only SELECT ... FOR UPDATE settling read must run
      // BEFORE the revert write. A real mock cannot reproduce Postgres FOR UPDATE
      // blocking, so the ORDER of $queryRaw relative to the revert updateMany is the
      // observable proof the lock is taken first. Reverting settledInvoiceTx to a
      // plain read (dropping the $queryRaw) leaves $queryRaw uncalled -> RED here.
      expect(mp.$queryRaw).toHaveBeenCalled();
      const forUpdateOrder = mp.$queryRaw.mock.invocationCallOrder[0];
      const revertUpdateManyOrder =
        mp.invoice.updateMany.mock.invocationCallOrder[
          mp.invoice.updateMany.mock.invocationCallOrder.length - 1
        ];
      expect(forUpdateOrder).toBeLessThan(revertUpdateManyOrder);
    } finally {
      errSpy.mockRestore();
    }
  }, 20_000);

  it("F1 (negative): the start tx genuinely ROLLED BACK (store stays DRAFT, no token) -> the settled read sees DRAFT, does NOT revert, 500, and logs no 'unexpected state'", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    // The start tx rejects WITHOUT the CAS landing (mock rolls back on throw) — a
    // clean rollback. The store row stays DRAFT with no token.
    mp.$transaction.mockImplementationOnce(async () => {
      throw new Error("start tx rolled back cleanly");
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mp.invoice.updateMany.mockClear();

    try {
      const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
      expect(res.status).toBe(500);
      const stored = store.invoices.get(invoice.id);
      expect(stored?.status).toBe("DRAFT");
      expect(stored?.issuanceAttemptId).toBeNull();
      // The settling read DID run (lock taken) but NO revert write happened — the
      // settled row was a clean DRAFT, not our ISSUING.
      expect(mp.$queryRaw).toHaveBeenCalled();
      expect(mp.invoice.updateMany).not.toHaveBeenCalled();
      // A clean DRAFT is NOT an "unexpected state" — that log must not fire.
      const unexpectedLog = errSpy.mock.calls.find(
        (args) => typeof args[0] === "string" && args[0].includes("unexpected state"),
      );
      expect(unexpectedLog).toBeUndefined();
      expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  }, 20_000);

  it("F1 (negative): a FOREIGN issuance owns the settled row (ISSUING, different token) -> the token-conditional revert does NOT fire, 500, 'unexpected state' logged, foreign row untouched", async () => {
    const invoice = await createDraft();
    storageMock.uploadBuffer.mockClear();
    const ambiguousErr = new Error("connection reset (ambiguous) + a foreign re-issuance");
    // The start tx rejects; by the time the reconciler settles, a DIFFERENT request
    // owns the row as ISSUING under a FOREIGN token. Plant that state and DON'T roll
    // it back (models a concurrent foreign issuance that legitimately holds the row).
    mp.$transaction.mockImplementationOnce(async () => {
      const row = store.invoices.get(invoice.id)!;
      store.invoices.set(invoice.id, {
        ...row,
        status: "ISSUING",
        issuedAt: new Date(),
        issuanceAttemptId: "foreign-attempt-token",
      });
      throw ambiguousErr;
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mp.invoice.updateMany.mockClear();

    try {
      const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
        params: Promise.resolve({ id: invoice.id }),
      });
      expect(res.status).toBe(500);
      // The foreign issuance's row is NEVER clobbered by our reconcile.
      const stored = store.invoices.get(invoice.id);
      expect(stored?.status).toBe("ISSUING");
      expect(stored?.issuanceAttemptId).toBe("foreign-attempt-token");
      expect(mp.$queryRaw).toHaveBeenCalled();
      // Token-conditional: our revert (updateMany) must NOT have run against the
      // foreign row.
      expect(mp.invoice.updateMany).not.toHaveBeenCalled();
      const unexpectedLog = errSpy.mock.calls.find(
        (args) => typeof args[0] === "string" && args[0].includes("unexpected state"),
      );
      expect(unexpectedLog).toBeDefined();
      expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  }, 20_000);
});

describe("issue() round-7: shared finalization reconciler (R7-2)", () => {
  it("R7-2(2): the final finalize attempt COMMITS but the client sees a rejection -> reconciler re-reads ISSUED+our token+our path -> SUCCESS 200, no false-exhaustion 500", async () => {
    const invoice = await createDraft();
    const s3Path = `invoices/${invoice.id}.pdf`;
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING, our token); finalize attempts #2,#3 reject; #4
    // (final) COMMITS the ISSUED+s3Path write, then rejects (ambiguous) so
    // finalizeIssued exhausts. The reconciler must catch the landed commit.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async () => {
        throw new Error("finalize blip 1");
      })
      .mockImplementationOnce(async () => {
        throw new Error("finalize blip 2");
      })
      .mockImplementationOnce(async (...a) => {
        await baseUpdateMany(...a); // ISSUED + s3Path lands in the store
        throw new Error("finalize blip 3 (committed-but-ambiguous)");
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("ISSUED");
    expect(body.invoice.s3Path).toBe(s3Path);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUED");
    expect(stored?.s3Path).toBe(s3Path);
    // F2 / MUTATION SMOKE (a): the finalize reconciler settled under the id-only FOR
    // UPDATE lock before branching (a plain read could observe the still-committing
    // ISSUED as stale ISSUING and 500 falsely). Dropping the $queryRaw -> RED here.
    expect(mp.$queryRaw).toHaveBeenCalled();
  }, 20_000);

  it("R7-2(3): our finalize commit landed, then a mark-paid raced in (row PAID, same token+path) before our re-read -> reconciler accepts PAID as SUCCESS 200", async () => {
    const invoice = await createDraft();
    const s3Path = `invoices/${invoice.id}.pdf`;
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING, our token). #2 finalize CAS: our frozen write
    // already applied (ambiguous earlier) AND a mark-paid legitimately advanced the
    // row to PAID (still OUR token + OUR path) before our CAS matched -> count 0.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async () => {
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, { ...row, status: "PAID", s3Path, paidAt: new Date() });
        return { count: 0 };
      });

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    renderSpy.mockRestore();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("PAID");
    expect(body.invoice.s3Path).toBe(s3Path);
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("PAID");
    expect(stored?.paidAt).not.toBeNull();
  }, 20_000);

  it("R7-2(4): the re-read shows our frozen s3Path but under a FOREIGN attempt token -> rejected (500, foreign-issuance log), no state write", async () => {
    const invoice = await createDraft();
    const s3Path = `invoices/${invoice.id}.pdf`;
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING, our token). #2 finalize CAS: a FOREIGN issuance
    // owns the row at our path (ISSUED, s3Path ours, but a DIFFERENT token) -> count 0.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async () => {
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, {
          ...row,
          status: "ISSUED",
          s3Path,
          issuanceAttemptId: "foreign-attempt-token",
        });
        return { count: 0 };
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const foreignLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" &&
        args[0].includes("finalize reconcile") &&
        args[0].includes("foreign"),
    );
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(res.status).toBe(500);
    // The reconciler never claimed success on a foreign document, and wrote nothing.
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("ISSUED");
    expect(stored?.s3Path).toBe(s3Path);
    expect(stored?.issuanceAttemptId).toBe("foreign-attempt-token");
    expect(foreignLog).toBeDefined();
  }, 20_000);
});

describe("issue() round-8: finalize null-branch log (F2) + count-1 VOID contract (F3)", () => {
  it("F2: the finalize count-0 reconcile finds the row GONE after issue -> 500 WITH a structured log (the null branch previously 500'd silently)", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING, our token). #2 finalize CAS matches nothing AND
    // the row vanishes (a concurrent delete) -> the settled reconcile re-read is null.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async () => {
        store.invoices.delete(invoice.id);
        return { count: 0 };
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const nullLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" &&
        args[0].includes("finalize reconcile") &&
        args[0].includes("no invoice"),
    );
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(res.status).toBe(500);
    // F2: the null branch now emits a structured log (invoiceId/attemptId/s3Path) so
    // an operator can reconcile the orphaned S3 object — it no longer 500s silently.
    expect(nullLog).toBeDefined();
    const payload = nullLog![1] as { invoiceId: string; attemptId: string; s3Path: string };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.s3Path).toBe(`invoices/${invoice.id}.pdf`);
    // The settling lock was still taken before the null branch resolved.
    expect(mp.$queryRaw).toHaveBeenCalled();
  }, 20_000);

  it("F3: finalize wins ISSUED (count 1) but a concurrent void() lands BEFORE the count-1 re-read -> 409 with the authoritative VOID invoice (a VOID re-read must NOT return 200)", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING). #2 finalize CAS wins ISSUED (count 1), then a
    // concurrent void() flips the row to VOID before our count-1 re-read observes it.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async (...a) => {
        const result = await baseUpdateMany(...a); // finalize -> ISSUED, count 1
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, { ...row, status: "VOID" }); // void lands after
        return result;
      });

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    renderSpy.mockRestore();

    // The count-1 success path re-read saw VOID: F3 forbids a 200 there (res.ok would
    // tell the client issuance succeeded). It returns 409 + the authoritative VOID row.
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.invoice.status).toBe("VOID");
    const stored = store.invoices.get(invoice.id);
    expect(stored?.status).toBe("VOID");
  }, 20_000);
});

// ─── ROUND 9 (billing seam): convergent optional hardening ───────────────────
//
// From TWO independent gates (a codex review + a 3-lens opus panel), both of
// which rated the round-8 CAS fix SOUND with only OPTIONAL hardening left:
//   (1) an explicit server-side status ALLOWLIST on the count-1 finalize re-read
//       — accept only ISSUED/PAID as success, VOID as 409-loss, and log+500 on any
//       OTHER status (future lifecycle change / manual data corruption) instead of
//       silently returning it as a 2xx success; and
//   (3) the assertIssuable PRE-CHECK 409 carrying the authoritative row on a
//       concurrent VOID, so a stale on-screen DRAFT reconciles the same way the
//       finalize-path VOID already does (previously it 409'd with { error } only).
describe("issue() round-9: count-1 finalize status allowlist (hardening 1)", () => {
  it("count-1 finalize but the re-read finds an UNEXPECTED status (DRAFT — a future transition / manual data edit reverted it) -> structured 500 + log, NEVER a false 200", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS (real -> ISSUING). #2 finalize CAS wins ISSUED (count 1), then an
    // out-of-band transition reverts the row to DRAFT before our count-1 re-read.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async (...a) => {
        const result = await baseUpdateMany(...a); // finalize -> ISSUED, count 1
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, { ...row, status: "DRAFT" }); // unexpected status lands after
        return result;
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const unexpectedLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" &&
        args[0].includes("finalize count-1") &&
        args[0].includes("unexpected status"),
    );
    errSpy.mockRestore();
    renderSpy.mockRestore();

    // The allowlist accepts ONLY ISSUED/PAID as success; DRAFT is neither that nor VOID,
    // so it is a structured 500 — never a false 200 reporting issuance success.
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to finalize invoice issuance");
    expect(body.invoice).toBeUndefined();
    expect(unexpectedLog).toBeDefined();
    const payload = unexpectedLog![1] as { invoiceId: string; attemptId: string; actualStatus: string };
    expect(payload.invoiceId).toBe(invoice.id);
    expect(payload.actualStatus).toBe("DRAFT");
  }, 20_000);

  it("count-1 finalize but the re-read finds ISSUING (a stuck/foreign transient) -> structured 500 + log, NEVER a false 200", async () => {
    const invoice = await createDraft();
    const renderSpy = vi
      .spyOn(invoicePdfModule, "renderInvoicePdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4 stub"));
    const baseUpdateMany = mp.invoice.updateMany.getMockImplementation() as (
      ...args: unknown[]
    ) => Promise<{ count: number }>;
    // #1 START CAS. #2 finalize wins ISSUED (count 1), then the row is forced back to
    // ISSUING before the re-read — an impossible state under the current lifecycle.
    mp.invoice.updateMany
      .mockImplementationOnce((...a) => baseUpdateMany(...a))
      .mockImplementationOnce(async (...a) => {
        const result = await baseUpdateMany(...a);
        const row = store.invoices.get(invoice.id)!;
        store.invoices.set(invoice.id, { ...row, status: "ISSUING" });
        return result;
      });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const unexpectedLog = errSpy.mock.calls.find(
      (args) =>
        typeof args[0] === "string" &&
        args[0].includes("finalize count-1") &&
        args[0].includes("unexpected status"),
    );
    errSpy.mockRestore();
    renderSpy.mockRestore();

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to finalize invoice issuance");
    expect(body.invoice).toBeUndefined();
    expect(unexpectedLog).toBeDefined();
    const payload = unexpectedLog![1] as { actualStatus: string };
    expect(payload.actualStatus).toBe("ISSUING");
  }, 20_000);

  it("allowlist regression: a clean count-1 finalize landing on ISSUED still returns 200 with the invoice (the happy terminal is untouched)", async () => {
    const invoice = await createDraft();
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.status).toBe("ISSUED");
    expect(body.invoice.s3Path).toBe(`invoices/${invoice.id}.pdf`);
  }, 20_000);
});

describe("issue() round-9: pre-check VOID 409 carries the authoritative row (hardening 3)", () => {
  it("issue() on a row a concurrent void() already advanced to VOID -> pre-check 409 WITH the authoritative VOID invoice (so a stale DRAFT reconciles), NOT a bare { error }", async () => {
    const invoice = await createDraft();
    // A concurrent void() advanced the row to VOID before this issue request pre-reads.
    await voidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/void`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    // The pre-check now carries the serialized authoritative row (not just { error }),
    // shaped identically to the finalize-path VOID 409 the client already reconciles.
    expect(body.invoice).toBeDefined();
    expect(body.invoice.id).toBe(invoice.id);
    expect(body.invoice.status).toBe("VOID");
    // No render/upload happens on the pre-check reject path.
    expect(storageMock.uploadBuffer).not.toHaveBeenCalled();
  }, 20_000);

  it("pre-check negative: issue() on an already-ISSUED row -> 409 with { error } ONLY, no invoice body (only VOID carries the row)", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    // Second issue: pre-check sees ISSUED (not DRAFT, not VOID) -> plain-error 409.
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.invoice).toBeUndefined();
    expect(body.error).toBeDefined();
    expect(String(body.error).toLowerCase()).toContain("issued");
  }, 20_000);

  it("pre-check negative: issue() on a PAID row -> 409 with { error } ONLY, no invoice body", async () => {
    const invoice = await createDraft();
    await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    await markPaidPOST(jsonReq(`/api/admin/invoices/${invoice.id}/mark-paid`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.invoice).toBeUndefined();
    expect(body.error).toBeDefined();
  }, 20_000);
});

describe("issue() round-7: accurate lost-race 409 message (R7-3)", () => {
  it("R7-3: losing the DRAFT->ISSUING CAS -> 409 with the accurate 'no longer a draft' message (winner may still be ISSUING, so 'already issued' would be wrong)", async () => {
    const invoice = await createDraft();
    // Force the START CAS to match 0 rows: the winner already moved the row past
    // DRAFT between our pre-read and our CAS.
    mp.invoice.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("Invoice is no longer a draft (issuance in progress or complete)");
    expect(String(body.error).toLowerCase()).not.toContain("already issued");
  });

  it("R7-3: the OTHER loser path — pre-read finds the row already advanced (ISSUING) -> 409 with an accurate status label", async () => {
    const invoice = await createDraft();
    // A concurrent issuance is in flight when this request pre-reads: assertIssuable
    // 409s before the CAS, reporting the concrete current status.
    store.invoices.set(invoice.id, {
      ...store.invoices.get(invoice.id)!,
      status: "ISSUING",
      issuedAt: new Date(),
      issuanceAttemptId: "attempt-in-flight",
    });
    const res = await issuePOST(jsonReq(`/api/admin/invoices/${invoice.id}/issue`, "POST"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(String(body.error).toLowerCase()).toContain("issuing");
  });
});

// ─── T7: currency restricted to USD ────────────────────────────────────────

describe("currency is restricted to USD (renderer hardcodes '$')", () => {
  it("create with currency 'EUR' -> 400, no write", async () => {
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), currency: "EUR" }));
    expect(res.status).toBe(400);
    expect(mp.invoice.create).not.toHaveBeenCalled();
  });

  it("create with currency 'USD' -> 201", async () => {
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", { ...validPayload(), currency: "USD" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.invoice.currency).toBe("USD");
  });

  it("create with currency omitted -> 201, defaults to USD", async () => {
    const res = await createPOST(jsonReq("/api/admin/invoices", "POST", validPayload()));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.invoice.currency).toBe("USD");
  });

  it("PATCH with currency 'EUR' -> 400, no write", async () => {
    const invoice = await createDraft();
    mp.invoice.updateMany.mockClear();
    const res = await detailPATCH(
      jsonReq(`/api/admin/invoices/${invoice.id}`, "PATCH", { ...validPayload(), currency: "EUR" }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(400);
    expect(mp.invoice.updateMany).not.toHaveBeenCalled();
  });
});

// ─── PREFILL ─────────────────────────────────────────────────────────────────

describe("GET /api/admin/invoices/prefill", () => {
  it("returns BrandMembership count and SiteSettings.brandSeatPriceUsd", async () => {
    const res = await prefillGET(jsonReq("/api/admin/invoices/prefill?brandId=brand-1", "GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.seats).toBe(25);
    expect(body.perSeat).toBe(49);
    expect(body.brandName).toBe("Creator Catalyst");
  });

  it("400 without brandId", async () => {
    const res = await prefillGET(jsonReq("/api/admin/invoices/prefill", "GET"));
    expect(res.status).toBe(400);
  });

  it("404 for a CREATOR-role brandId", async () => {
    const res = await prefillGET(jsonReq("/api/admin/invoices/prefill?brandId=creator-1", "GET"));
    expect(res.status).toBe(404);
  });
});

// ─── Cross-tenant isolation sanity ──────────────────────────────────────────

describe("cross-tenant listing", () => {
  it("brandId filter on GET list only returns that brand's invoices", async () => {
    await createDraft({ brandId: "brand-1", billToName: "Creator Catalyst" });
    await createDraft({ brandId: "brand-2", billToName: "Other Org" });
    const res = await listGET(jsonReq("/api/admin/invoices?brandId=brand-2", "GET"));
    const body = await res.json();
    expect(body.invoices).toHaveLength(1);
    expect(body.invoices[0].brandId).toBe("brand-2");
  });
});
