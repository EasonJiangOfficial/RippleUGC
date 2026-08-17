"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useEffect, useMemo, useState } from "react";
import { X, Plus, Trash2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  ALL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  MAX_LINE_ITEMS,
  type BrandOption,
  type InvoiceLineItemUI,
  type InvoicePaymentMethod,
  type InvoiceStructure,
  type InvoiceUI,
} from "./invoice-ui-types";

interface InvoiceFormModalProps {
  brands: BrandOption[];
  initial: InvoiceUI | null;
  onClose: () => void;
  onSaved: (invoice: InvoiceUI) => void;
}

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

function blankLineItem(): InvoiceLineItemUI {
  return { title: "", description: "", quantity: 1, unitAmount: 0, amount: 0 };
}

function fmtMoney(n: number): string {
  if (!Number.isFinite(n)) return "$0.00";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function InvoiceFormModal({ brands, initial, onClose, onSaved }: InvoiceFormModalProps) {
  const isEdit = initial !== null;

  const [brandId, setBrandId] = useState(initial?.brandId ?? "");
  const [structure, setStructure] = useState<InvoiceStructure>(initial?.structure ?? "SEAT_BASED");
  const [seats, setSeats] = useState<string>(initial?.seats != null ? String(initial.seats) : "");
  const [perSeat, setPerSeat] = useState<string>(initial?.perSeat != null ? String(initial.perSeat) : "");
  const [flatMonthly, setFlatMonthly] = useState<string>(
    initial?.flatMonthly != null ? String(initial.flatMonthly) : "",
  );
  const [invoiceDate, setInvoiceDate] = useState(toDateInputValue(initial?.invoiceDate ?? new Date().toISOString()));
  const [dueDate, setDueDate] = useState(toDateInputValue(initial?.dueDate ?? null));
  const [terms, setTerms] = useState(initial?.terms ?? "Due on receipt");
  const [periodLabel, setPeriodLabel] = useState(initial?.periodLabel ?? "");
  const [tax, setTax] = useState<string>(String(initial?.tax ?? 0));
  const [paymentMethods, setPaymentMethods] = useState<InvoicePaymentMethod[]>(
    initial?.paymentMethods ?? [...ALL_PAYMENT_METHODS],
  );
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [billToName, setBillToName] = useState(initial?.billToName ?? "");
  const [billToEmail, setBillToEmail] = useState(initial?.billToEmail ?? "");
  const [billToLine, setBillToLine] = useState(initial?.billToLine ?? "");
  const [coverNote, setCoverNote] = useState(initial?.coverNote ?? "");
  const [lineItems, setLineItems] = useState<InvoiceLineItemUI[]>(
    initial?.lineItems.map((li) => ({ ...li, description: li.description ?? "" })) ?? [blankLineItem()],
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Prefill on brand pick (create mode only — never overwrite an edit).
  useEffect(() => {
    if (isEdit || !brandId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/invoices/prefill?brandId=${encodeURIComponent(brandId)}`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        setSeats(String(data.seats ?? 0));
        setPerSeat(String(data.perSeat ?? 0));
        setBillToName((prev) => prev || data.brandName || "");
        setBillToEmail((prev) => prev || data.billToEmail || "");
        setLineItems((prev) => {
          if (prev.length !== 1 || prev[0].title.trim()) return prev;
          const seatsN = Number(data.seats ?? 0);
          const rateN = Number(data.perSeat ?? 0);
          return [
            {
              title: "Ripple UGC — Creator Access",
              description: `Platform access for ${data.brandName ?? "this org"}. Billed per active creator seat.`,
              quantity: seatsN,
              unitAmount: rateN,
              amount: seatsN * rateN,
            },
          ];
        });
      } catch {
        // best-effort prefill
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId, isEdit]);

  const totals = useMemo(() => {
    const subtotal = lineItems.reduce((sum, li) => sum + li.quantity * li.unitAmount, 0);
    const taxAmount = Number(tax) || 0;
    return { subtotal, tax: taxAmount, total: subtotal + taxAmount };
  }, [lineItems, tax]);

  function updateLineItem(index: number, patch: Partial<InvoiceLineItemUI>) {
    setLineItems((prev) =>
      prev.map((li, i) => {
        if (i !== index) return li;
        const next = { ...li, ...patch };
        next.amount = next.quantity * next.unitAmount;
        return next;
      }),
    );
  }

  function addLineItem() {
    setLineItems((prev) => (prev.length >= MAX_LINE_ITEMS ? prev : [...prev, blankLineItem()]));
  }

  function removeLineItem(index: number) {
    setLineItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  function toggleMethod(method: InvoicePaymentMethod) {
    setPaymentMethods((prev) =>
      prev.includes(method) ? prev.filter((m) => m !== method) : [...prev, method],
    );
  }

  async function handleSubmit() {
    setError(null);
    if (!brandId) {
      setError("Select an organization");
      return;
    }
    if (paymentMethods.length === 0) {
      setError("Select at least one payment method");
      return;
    }
    if (lineItems.some((li) => !li.title.trim())) {
      setError("Every line item needs a title");
      return;
    }

    const payload = {
      brandId,
      structure,
      seats: structure === "SEAT_BASED" ? Number(seats) || null : null,
      perSeat: structure === "SEAT_BASED" ? Number(perSeat) || null : null,
      flatMonthly: structure === "FLAT_MONTHLY" ? Number(flatMonthly) || null : null,
      invoiceDate: new Date(`${invoiceDate}T00:00:00.000Z`).toISOString(),
      dueDate: dueDate ? new Date(`${dueDate}T00:00:00.000Z`).toISOString() : null,
      terms,
      periodLabel: periodLabel || null,
      tax: Number(tax) || 0,
      paymentMethods,
      notes: notes || null,
      billToName,
      billToEmail: billToEmail || null,
      billToLine: billToLine || null,
      coverNote: coverNote || null,
      lineItems: lineItems.map((li) => ({
        title: li.title,
        description: li.description || null,
        quantity: li.quantity,
        unitAmount: li.unitAmount,
      })),
    };

    setSaving(true);
    try {
      const url = isEdit ? `/api/admin/invoices/${initial!.id}` : "/api/admin/invoices";
      const res = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to save invoice");
        return;
      }
      onSaved(data.invoice as InvoiceUI);
    } catch {
      setError("Network error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
      <Card className="w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-themed">{isEdit ? "Edit invoice" : "New invoice"}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--surface-hover)] text-themed-muted">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mb-4 px-3 py-2 rounded-lg bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] text-sm">{error}</div>
        )}

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Organization</label>
            <Select value={brandId || "__empty__"} onValueChange={(v) => setBrandId(v)} disabled={isEdit}>
              <SelectTrigger className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed disabled:opacity-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value="__empty__">Select an organization…</SelectItem>
              {brands.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.brandName ?? b.email}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </div>

          {/* Structure toggle */}
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Billing structure</label>
            <div className="inline-flex rounded-lg border border-themed overflow-hidden">
              <button
                type="button"
                onClick={() => setStructure("SEAT_BASED")}
                className={`px-3 py-1.5 text-sm ${structure === "SEAT_BASED" ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]" : "text-themed-muted"}`}
              >
                Seat-based
              </button>
              <button
                type="button"
                onClick={() => setStructure("FLAT_MONTHLY")}
                className={`px-3 py-1.5 text-sm ${structure === "FLAT_MONTHLY" ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]" : "text-themed-muted"}`}
              >
                Flat monthly
              </button>
            </div>
          </div>

          {structure === "SEAT_BASED" ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-themed-muted mb-1">Seats</label>
                <input
                  type="number"
                  min="1"
                  value={seats}
                  onChange={(e) => setSeats(e.target.value)}
                  className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-themed-muted mb-1">Per-seat rate ($)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={perSeat}
                  onChange={(e) => setPerSeat(e.target.value)}
                  className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Flat monthly fee ($)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={flatMonthly}
                onChange={(e) => setFlatMonthly(e.target.value)}
                className="w-full max-w-[200px] rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Invoice date</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Due date</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Terms</label>
              <input
                type="text"
                value={terms}
                onChange={(e) => setTerms(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Period label</label>
              <input
                type="text"
                placeholder="July 2026"
                value={periodLabel}
                onChange={(e) => setPeriodLabel(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Tax ($)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={tax}
                onChange={(e) => setTax(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
          </div>

          {/* Bill-to */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Bill-to name</label>
              <input
                type="text"
                value={billToName}
                onChange={(e) => setBillToName(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1">Bill-to email</label>
              <input
                type="email"
                value={billToEmail}
                onChange={(e) => setBillToEmail(e.target.value)}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
              />
            </div>
          </div>

          {/* Payment methods */}
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Payment methods</label>
            <div className="flex flex-wrap gap-3">
              {ALL_PAYMENT_METHODS.map((method) => (
                <label key={method} className="flex items-center gap-1.5 text-sm text-themed">
                  <input
                    type="checkbox"
                    checked={paymentMethods.includes(method)}
                    onChange={() => toggleMethod(method)}
                  />
                  {PAYMENT_METHOD_LABEL[method]}
                </label>
              ))}
            </div>
          </div>

          {/* Line items */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-themed-muted">Line items</label>
              <button
                type="button"
                onClick={addLineItem}
                disabled={lineItems.length >= MAX_LINE_ITEMS}
                className="inline-flex items-center gap-1 text-xs text-[var(--link)] disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> Add item
              </button>
            </div>
            <div className="space-y-2">
              {lineItems.map((item, index) => (
                <div key={index} className="rounded-lg border border-themed p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Title"
                      value={item.title}
                      onChange={(e) => updateLineItem(index, { title: e.target.value })}
                      className="flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                    />
                    <button
                      type="button"
                      onClick={() => removeLineItem(index)}
                      disabled={lineItems.length <= 1}
                      className="p-1 rounded hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="Description (optional)"
                    value={item.description}
                    onChange={(e) => updateLineItem(index, { description: e.target.value })}
                    className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Qty"
                      value={item.quantity}
                      onChange={(e) => updateLineItem(index, { quantity: Number(e.target.value) })}
                      className="rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Unit price"
                      value={item.unitAmount}
                      onChange={(e) => updateLineItem(index, { unitAmount: Number(e.target.value) })}
                      className="rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                    />
                    <div className="flex items-center justify-end font-mono text-sm text-themed">
                      {fmtMoney(item.quantity * item.unitAmount)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Overrides */}
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Cover note override (optional)</label>
            <textarea
              value={coverNote}
              onChange={(e) => setCoverNote(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-2 py-1.5 text-sm text-themed"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Notes override (optional)</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-2 py-1.5 text-sm text-themed"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1">Bill-to service line (optional)</label>
            <input
              type="text"
              value={billToLine}
              onChange={(e) => setBillToLine(e.target.value)}
              className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-9 px-2 text-sm text-themed"
            />
          </div>

          {/* Totals preview */}
          <div className="rounded-lg border border-themed p-3 flex items-center justify-between">
            <div className="text-sm text-themed-muted">
              Subtotal {fmtMoney(totals.subtotal)} + Tax {fmtMoney(totals.tax)}
            </div>
            <div className="text-lg font-bold font-mono text-themed">{fmtMoney(totals.total)}</div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm text-themed-muted hover:bg-[var(--surface-hover)]"
            >
              Cancel
            </button>
            <button
              onClick={handleSubmit}
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)] text-[var(--accent-fill-label)] text-sm font-medium disabled:opacity-50"
            >
              {saving ? "Saving..." : isEdit ? "Save changes" : "Create invoice"}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
