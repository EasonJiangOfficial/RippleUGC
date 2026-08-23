"use client";

import { Download, FileEdit, Send, CheckCircle2, Ban, Trash2 } from "lucide-react";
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

const STATUS_STYLE: Record<InvoiceStatus, string> = {
  DRAFT: "bg-[var(--surface-hover)] text-themed",
  ISSUING: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  ISSUED: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]",
  PAID: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]",
  VOID: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]",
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
    return <p className="text-sm text-themed-muted py-8 text-center">Loading invoices...</p>;
  }
  if (invoices.length === 0) {
    return <p className="text-sm text-themed-muted py-8 text-center">No invoices yet</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--glass-border)]">
            <th className="text-left py-3 px-3 text-themed-muted font-medium">Number</th>
            <th className="text-left py-3 px-3 text-themed-muted font-medium">Org</th>
            <th className="text-left py-3 px-3 text-themed-muted font-medium">Invoice date</th>
            <th className="text-right py-3 px-3 text-themed-muted font-medium">Total</th>
            <th className="text-center py-3 px-3 text-themed-muted font-medium">Status</th>
            <th className="text-right py-3 px-3 text-themed-muted font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((invoice) => {
            const busy = busyId === invoice.id;
            return (
              <tr key={invoice.id} className="border-b border-themed hover:bg-[var(--surface-hover)] transition-colors">
                <td className="py-3 px-3 font-mono text-xs text-themed">{invoice.invoiceNumber}</td>
                <td className="py-3 px-3 font-medium text-themed">{invoice.billToName}</td>
                <td className="py-3 px-3 text-themed-muted font-mono text-xs">{fmtDate(invoice.invoiceDate)}</td>
                <td className="py-3 px-3 text-right font-mono tabular-nums text-themed">{fmtMoney(invoice.total)}</td>
                <td className="py-3 px-3 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${STATUS_STYLE[invoice.status]}`}>
                    {STATUS_LABEL[invoice.status]}
                  </span>
                </td>
                <td className="py-3 px-3">
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      title={invoice.status === "ISSUING" ? "Issuing…" : "Download PDF"}
                      onClick={() => onDownload(invoice)}
                      disabled={invoice.status === "VOID" || invoice.status === "ISSUING" || busy}
                      className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] transition-colors disabled:opacity-30"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    {invoice.status === "DRAFT" && (
                      <button
                        title="Edit"
                        onClick={() => onEdit(invoice)}
                        disabled={busy}
                        className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] transition-colors disabled:opacity-30"
                      >
                        <FileEdit className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {invoice.status === "DRAFT" && (
                      <button
                        title="Issue"
                        onClick={() => onIssue(invoice)}
                        disabled={busy}
                        className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)] transition-colors disabled:opacity-30"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {invoice.status === "ISSUED" && (
                      <button
                        title="Mark paid"
                        onClick={() => onMarkPaid(invoice)}
                        disabled={busy}
                        className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)] transition-colors disabled:opacity-30"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(invoice.status === "DRAFT" ||
                      invoice.status === "ISSUING" ||
                      invoice.status === "ISSUED") && (
                      <button
                        title={invoice.status === "ISSUING" ? "Void stuck issuance" : "Void"}
                        onClick={() => onVoid(invoice)}
                        disabled={busy}
                        className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] transition-colors disabled:opacity-30"
                      >
                        <Ban className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {invoice.status === "DRAFT" && (
                      <button
                        title="Delete"
                        onClick={() => onDelete(invoice)}
                        disabled={busy}
                        className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] transition-colors disabled:opacity-30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
