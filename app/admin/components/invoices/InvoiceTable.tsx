"use client";

import { Download, FileEdit, Send, CheckCircle2, Ban, Trash2 } from "lucide-react";
import { Table, type TableColumn } from "@/components/ui/Table";
import type { InvoiceStatus, InvoiceUI } from "./invoice-ui-types";

interface InvoiceTableProps {
  invoices: InvoiceUI[];
  loading: boolean;
  busyId: string | null;
  onEdit: (invoice: InvoiceUI) => void;
  onDownload: (invoice: InvoiceUI) => void;
  onIssue: (invoice: InvoiceUI) => void;
  onMarkPaid: (invoice: InvoiceUI) => void;
  onVoid: (invoice: InvoiceUI) => void;
  onDelete: (invoice: InvoiceUI) => void;
}

// Status is typographic in V2.1 — a 7px square dot plus a micro mono label in
// the status colour, never a filled pill (visual spec § Components → Status).
const STATUS_INK: Record<InvoiceStatus, string> = {
  DRAFT: "text-themed-muted",
  ISSUING: "text-[var(--color-warning)]",
  ISSUED: "text-[var(--color-primary)]",
  PAID: "text-[var(--color-success)]",
  VOID: "text-[var(--color-danger)]",
};

// ISSUING is a transient in-flight state; show a friendlier label than the raw enum.
const STATUS_LABEL: Record<InvoiceStatus, string> = {
  DRAFT: "DRAFT",
  ISSUING: "Issuing…",
  ISSUED: "ISSUED",
  PAID: "PAID",
  VOID: "VOID",
};

function fmtMoney(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric", timeZone: "UTC" });
}

export default function InvoiceTable({
  invoices,
  loading,
  busyId,
  onEdit,
  onDownload,
  onIssue,
  onMarkPaid,
  onVoid,
  onDelete,
}: InvoiceTableProps) {
  if (loading) {
    return <p className="py-8 text-center text-body-sm text-themed-muted">Loading invoices...</p>;
  }
  if (invoices.length === 0) {
    return <p className="py-8 text-center text-body-sm text-themed-muted">No invoices yet</p>;
  }

  // One icon action. `title` is the accessible name AND the tooltip, exactly as
  // it was before — these are icon-only buttons and always have been.
  const action = (
    key: string,
    label: string,
    Icon: typeof Download,
    ink: string,
    onClick: () => void,
    disabled: boolean,
  ) => (
    <button
      key={key}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`p-1.5 transition-colors duration-state ease-state disabled:opacity-30 ${ink}`}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );

  const columns: ReadonlyArray<TableColumn<InvoiceUI>> = [
    {
      key: "number",
      header: "Number",
      render: (i) => <span className="font-mono text-mono-data text-themed">{i.invoiceNumber}</span>,
    },
    {
      key: "org",
      header: "Org",
      render: (i) => <span className="font-medium text-themed">{i.billToName}</span>,
    },
    {
      key: "date",
      header: "Invoice date",
      render: (i) => (
        <span className="font-mono text-mono-data tabular-nums text-themed-muted">
          {fmtDate(i.invoiceDate)}
        </span>
      ),
    },
    {
      key: "total",
      header: "Total",
      align: "right",
      render: (i) => (
        <span className="font-mono tabular-nums text-themed">{fmtMoney(i.total)}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (i) => (
        <span className={`inline-flex items-center gap-1.5 font-mono text-micro uppercase ${STATUS_INK[i.status]}`}>
          <span className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden />
          {STATUS_LABEL[i.status]}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (i) => {
        const busy = busyId === i.id;
        const accent = "text-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]";
        const ok = "text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)]";
        const danger = "text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)]";
        return (
          <div className="flex items-center justify-end gap-1.5">
            {action(
              "download",
              i.status === "ISSUING" ? "Issuing…" : "Download PDF",
              Download,
              accent,
              () => onDownload(i),
              i.status === "VOID" || i.status === "ISSUING" || busy,
            )}
            {i.status === "DRAFT" &&
              action("edit", "Edit", FileEdit, accent, () => onEdit(i), busy)}
            {i.status === "DRAFT" &&
              action("issue", "Issue", Send, ok, () => onIssue(i), busy)}
            {i.status === "ISSUED" &&
              action("paid", "Mark paid", CheckCircle2, ok, () => onMarkPaid(i), busy)}
            {(i.status === "DRAFT" || i.status === "ISSUING" || i.status === "ISSUED") &&
              action(
                "void",
                i.status === "ISSUING" ? "Void stuck issuance" : "Void",
                Ban,
                danger,
                () => onVoid(i),
                busy,
              )}
            {i.status === "DRAFT" &&
              action("delete", "Delete", Trash2, danger, () => onDelete(i), busy)}
          </div>
        );
      },
    },
  ];

  return <Table columns={columns} rows={invoices} rowKey={(i) => i.id} />;
}
