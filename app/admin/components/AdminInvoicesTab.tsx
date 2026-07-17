"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { FileText, Plus } from "lucide-react";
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

  const loadInvoices = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/invoices");
      if (res.ok) {
        const data = await res.json();
        setInvoices(data.invoices);
      }
    } catch {
      // ignore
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
        // A 409 carrying the authoritative invoice means a concurrent void() superseded
        // this issuance. Reconcile the on-screen row ONLY when the 409 body is fully
        // trustworthy: the failed action is `issue` (the only route that returns a
        // 409-with-row, and always a VOID one — both the pre-check and finalize paths),
        // the returned invoice IS this row (id match — never key a replacement on a
        // foreign/mismatched id), and its status is the expected VOID. Any malformed,
        // mismatched, non-VOID, or wrong-action 409 body falls through to the plain
        // error toast and NEVER replaces the row.
        if (
          res.status === 409 &&
          action === "issue" &&
          data?.invoice &&
          data.invoice.id === invoice.id &&
          data.invoice.status === "VOID"
        ) {
          setInvoices((prev) => prev.map((i) => (i.id === invoice.id ? data.invoice : i)));
          showBanner(`Error: Invoice ${invoice.invoiceNumber} was voided by another action`);
          return;
        }
        showBanner(`Error: ${data.error ?? "Action failed"}`);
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
      {banner && (
        <div
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error") ? "bg-red-500/20 text-red-400" : "bg-emerald-500/20 text-emerald-400"
          }`}
        >
          {banner}
        </div>
      )}

      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
            <FileText className="w-5 h-5 text-blue-500" />
            Invoices
          </h2>
          <button
            onClick={handleCreate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white text-xs font-medium transition-colors"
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
      </div>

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
