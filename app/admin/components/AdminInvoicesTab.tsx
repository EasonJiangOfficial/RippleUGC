"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { FileText, Plus } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import InvoiceTable from "./invoices/InvoiceTable";
import InvoiceFormModal from "./invoices/InvoiceFormModal";
import type { BrandOption, InvoiceUI } from "./invoices/invoice-ui-types";

export default function AdminInvoicesTab() {
  const [invoices, setInvoices] = useState<InvoiceUI[]>([]);
  const [brands, setBrands] = useState<BrandOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<InvoiceUI | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  // Owner decision ("invoice notice"): a 409-class conflict from the
  // finalize(issue)/mark-paid CAS (invoice-CAS PR #871 — voided/changed
  // concurrently) leaves the on-screen row stale. Surface a persistent
  // notice (does NOT auto-dismiss like `banner`) with an explicit refresh
  // action instead of leaving the stale row silently in place. A 500 from
  // the same routes is NOT this class — it keeps the existing generic
  // `banner` error handling.
  const [conflictNotice, setConflictNotice] = useState(false);

  // Returns true ONLY when the authoritative list was refetched and applied
  // (2xx + parsed). A rejected fetch or a non-2xx response returns false so
  // callers (notably the conflict-notice Refresh) can distinguish a verified
  // reload from a silent failure and avoid dismissing a warning over stale rows.
  const loadInvoices = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/admin/invoices");
      if (res.ok) {
        const data = await res.json();
        setInvoices(data.invoices);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBrands = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/brand-billing");
      if (res.ok) {
        const data = await res.json();
        setBrands(data.brands);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadInvoices();
    loadBrands();
  }, [loadInvoices, loadBrands]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 6000);
  }

  function handleCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  function handleEdit(invoice: InvoiceUI) {
    setEditing(invoice);
    setFormOpen(true);
  }

  function handleSaved(invoice: InvoiceUI) {
    setFormOpen(false);
    setEditing(null);
    setInvoices((prev) => {
      const exists = prev.some((i) => i.id === invoice.id);
      return exists ? prev.map((i) => (i.id === invoice.id ? invoice : i)) : [invoice, ...prev];
    });
    showBanner(`Invoice ${invoice.invoiceNumber} saved`);
  }

  async function handleDownload(invoice: InvoiceUI) {
    setBusyId(invoice.id);
    try {
      const res = await fetch(`/api/admin/invoices/${invoice.id}/pdf`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showBanner(`Error: ${data.error ?? "Failed to download"}`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${invoice.invoiceNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  async function runAction(invoice: InvoiceUI, action: "issue" | "mark-paid" | "void") {
    if (action === "void" && !confirm(`Void invoice ${invoice.invoiceNumber}? This cannot be undone.`)) {
      return;
    }
    setBusyId(invoice.id);
    try {
      const res = await fetch(`/api/admin/invoices/${invoice.id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        // Conflict class (owner decision "invoice notice"): a 409 from the
        // finalize(issue)/mark-paid CAS means the row was voided/changed
        // concurrently (invoice-CAS PR #871). ONLY these two routes' 409s are
        // this class — a 500 (or a 409 from void/delete) does NOT set the
        // persistent notice; it falls straight to the generic banner below.
        //
        // This is ADDITIVE, not a replacement: the pre-existing hardened
        // validation (round-8/round-9) for the specific "issue" 409-with-row
        // case is preserved byte-for-byte (id match, VOID-only reconciliation,
        // the exact "was voided by another action" toast) so a malformed,
        // mismatched, non-VOID, or wrong-action 409 body still NEVER replaces
        // the row. The persistent notice layers on top of whichever banner
        // fires, giving the admin an explicit refresh action instead of
        // relying on the auto-dismissing toast alone.
        const isConflictClass = res.status === 409 && (action === "issue" || action === "mark-paid");
        if (
          isConflictClass &&
          action === "issue" &&
          data?.invoice &&
          data.invoice.id === invoice.id &&
          data.invoice.status === "VOID"
        ) {
          setInvoices((prev) => prev.map((i) => (i.id === invoice.id ? data.invoice : i)));
          showBanner(`Error: Invoice ${invoice.invoiceNumber} was voided by another action`);
        } else {
          showBanner(`Error: ${data.error ?? "Action failed"}`);
        }
        if (isConflictClass) {
          setConflictNotice(true);
        }
        return;
      }
      setInvoices((prev) => prev.map((i) => (i.id === invoice.id ? data.invoice : i)));
      showBanner(`Invoice ${invoice.invoiceNumber} updated`);
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  // Refresh action for the conflict notice: refetches the authoritative list
  // (never appends — loadInvoices replaces state wholesale via setInvoices,
  // so double-clicking is idempotent: each click issues one refetch and the
  // result never duplicates rows). Dismisses the notice ONLY after a
  // verified-successful reload (loadInvoices returns true); a failed refetch
  // (fetch rejects or non-2xx) keeps the notice up over the stale rows and
  // surfaces the generic error banner so the warning is never removed while
  // the on-screen data is still stale.
  async function handleConflictRefresh() {
    const refreshed = await loadInvoices();
    if (refreshed) {
      setConflictNotice(false);
    } else {
      showBanner("Error: Failed to refresh — please try again");
    }
  }

  async function handleDelete(invoice: InvoiceUI) {
    if (!confirm(`Delete draft invoice ${invoice.invoiceNumber}?`)) return;
    setBusyId(invoice.id);
    try {
      const res = await fetch(`/api/admin/invoices/${invoice.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showBanner(`Error: ${data.error ?? "Failed to delete"}`);
        return;
      }
      setInvoices((prev) => prev.filter((i) => i.id !== invoice.id));
      showBanner(`Invoice ${invoice.invoiceNumber} deleted`);
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <motion.div
      key="invoices"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {conflictNotice && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-sm font-medium bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
        >
          <span>This invoice changed in another session — refresh</span>
          <button
            onClick={handleConflictRefresh}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] text-[var(--color-warning)] text-xs font-semibold transition-colors"
          >
            Refresh
          </button>
        </div>
      )}

      {banner && (
        <div
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error") ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]" : "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      <Card className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
            <FileText className="w-5 h-5 text-[var(--color-primary)]" />
            Invoices
          </h2>
          <button
            onClick={handleCreate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-foreground)] text-xs font-medium transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New invoice
          </button>
        </div>

        <InvoiceTable
          invoices={invoices}
          loading={loading}
          busyId={busyId}
          onEdit={handleEdit}
          onDownload={handleDownload}
          onIssue={(invoice) => runAction(invoice, "issue")}
          onMarkPaid={(invoice) => runAction(invoice, "mark-paid")}
          onVoid={(invoice) => runAction(invoice, "void")}
          onDelete={handleDelete}
        />
      </Card>

      {formOpen && (
        <InvoiceFormModal
          brands={brands}
          initial={editing}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
          onSaved={handleSaved}
        />
      )}
    </motion.div>
  );
}
