"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import {
  Building2,
  Send,
  DollarSign,
  Users,
  Pencil,
  Check,
  X,
} from "lucide-react";

interface BrandBillingData {
  id: string;
  email: string;
  brandName: string | null;
  stripeCustomerId: string | null;
  seatCount: number;
  createdAt: string;
}

export default function AdminBrandBillingTab() {
  const [brands, setBrands] = useState<BrandBillingData[]>([]);
  const [loading, setLoading] = useState(true);
  const [seatPrice, setSeatPrice] = useState(0);
  const [calendlyUrl, setCalendlyUrl] = useState("");
  const [editingPrice, setEditingPrice] = useState(false);
  const [editPrice, setEditPrice] = useState("");
  const [editingCalendly, setEditingCalendly] = useState(false);
  const [editCalendly, setEditCalendly] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingInvoiceId, setSendingInvoiceId] = useState<string | null>(null);
  const [invoiceResult, setInvoiceResult] = useState<string | null>(null);

  const loadBilling = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/brand-billing");
      if (res.ok) {
        const data = await res.json();
        setBrands(data.brands);
        setSeatPrice(data.brandSeatPriceUsd);
        setCalendlyUrl(data.brandCalendlyUrl ?? "");
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  const handleSaveSeatPrice = async () => {
    const newPrice = parseFloat(editPrice);
    if (isNaN(newPrice) || newPrice < 0) return;

    setSavingSettings(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandSeatPriceUsd: newPrice }),
      });
      if (res.ok) {
        setSeatPrice(newPrice);
        setEditingPrice(false);
      }
    } catch {
      // ignore
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveCalendly = async () => {
    setSavingSettings(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandCalendlyUrl: editCalendly || null }),
      });
      if (res.ok) {
        setCalendlyUrl(editCalendly);
        setEditingCalendly(false);
      }
    } catch {
      // ignore
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSendInvoice = async (brand: BrandBillingData) => {
    const amount = brand.seatCount * seatPrice;
    if (amount <= 0) {
      alert("Cannot send invoice: amount is $0. Check seat count and price.");
      return;
    }

    if (
      !confirm(
        `Send invoice to ${brand.brandName ?? brand.email}?\n\n${brand.seatCount} seats x $${seatPrice.toFixed(2)} = $${amount.toFixed(2)}`,
      )
    ) {
      return;
    }

    setSendingInvoiceId(brand.id);
    setInvoiceResult(null);

    try {
      const res = await fetch("/api/admin/brand-billing/invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: brand.id }),
      });
      const data = await res.json();

      if (!res.ok) {
        setInvoiceResult(`Error: ${data.error ?? "Failed to send invoice"}`);
      } else {
        setInvoiceResult(
          `Invoice sent to ${brand.brandName ?? brand.email}: $${(data.amountCents / 100).toFixed(2)}`,
        );
      }
      setTimeout(() => setInvoiceResult(null), 6000);
    } catch {
      setInvoiceResult("Network error");
    } finally {
      setSendingInvoiceId(null);
    }
  };

  return (
    <motion.div
      key="brand-billing"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {/* Settings */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 max-w-2xl">
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <DollarSign className="w-5 h-5 text-emerald-500" />
          Brand Billing Settings
        </h2>

        <div className="space-y-4">
          {/* Per-seat price */}
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-themed">Per-seat price</p>
              <p className="text-xs text-themed-muted">
                Charged per creator linked to a brand
              </p>
            </div>
            {editingPrice ? (
              <div className="flex items-center gap-2">
                <span className="text-sm text-themed-muted">$</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  className="w-24 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                  autoFocus
                />
                <button
                  onClick={handleSaveSeatPrice}
                  disabled={savingSettings}
                  className="p-1.5 rounded-lg hover:bg-emerald-500/20 text-emerald-400 transition-colors disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setEditingPrice(false)}
                  className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-lg font-bold font-mono tabular-nums text-themed">
                  ${seatPrice.toFixed(2)}
                </span>
                <button
                  onClick={() => {
                    setEditPrice(seatPrice.toString());
                    setEditingPrice(true);
                  }}
                  className="p-1.5 rounded-lg hover:bg-blue-500/20 text-blue-400 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Calendly URL */}
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-themed">Calendly URL</p>
              <p className="text-xs text-themed-muted">
                Link for brand &quot;Contact Sales&quot; CTA
              </p>
            </div>
            {editingCalendly ? (
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={editCalendly}
                  onChange={(e) => setEditCalendly(e.target.value)}
                  placeholder="https://calendly.com/..."
                  className="w-64 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
                  autoFocus
                />
                <button
                  onClick={handleSaveCalendly}
                  disabled={savingSettings}
                  className="p-1.5 rounded-lg hover:bg-emerald-500/20 text-emerald-400 transition-colors disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setEditingCalendly(false)}
                  className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-sm text-themed truncate max-w-[200px]">
                  {calendlyUrl || "Not set"}
                </span>
                <button
                  onClick={() => {
                    setEditCalendly(calendlyUrl);
                    setEditingCalendly(true);
                  }}
                  className="p-1.5 rounded-lg hover:bg-blue-500/20 text-blue-400 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Invoice result banner */}
      {invoiceResult && (
        <div
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            invoiceResult.startsWith("Error")
              ? "bg-red-500/20 text-red-400"
              : "bg-emerald-500/20 text-emerald-400"
          }`}
        >
          {invoiceResult}
        </div>
      )}

      {/* Brand table */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <Building2 className="w-5 h-5 text-blue-500" />
          Brand Accounts
        </h2>

        {loading ? (
          <p className="text-sm text-themed-muted py-8 text-center">
            Loading brands...
          </p>
        ) : brands.length === 0 ? (
          <p className="text-sm text-themed-muted py-8 text-center">
            No brand accounts yet
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/10">
                  <th className="text-left py-3 px-3 text-themed-muted font-medium">
                    Brand
                  </th>
                  <th className="text-left py-3 px-3 text-themed-muted font-medium">
                    Email
                  </th>
                  <th className="text-center py-3 px-3 text-themed-muted font-medium">
                    <Users className="w-4 h-4 inline mr-1" />
                    Seats
                  </th>
                  <th className="text-right py-3 px-3 text-themed-muted font-medium">
                    Amount
                  </th>
                  <th className="text-right py-3 px-3 text-themed-muted font-medium">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {brands.map((brand) => (
                  <tr
                    key={brand.id}
                    className="border-b border-white/5 hover:bg-white/5 transition-colors"
                  >
                    <td className="py-3 px-3 font-medium text-themed">
                      {brand.brandName ?? "Unnamed"}
                    </td>
                    <td className="py-3 px-3 text-themed-muted">
                      {brand.email}
                    </td>
                    <td className="py-3 px-3 text-center font-mono tabular-nums text-themed">
                      {brand.seatCount}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-themed">
                      ${(brand.seatCount * seatPrice).toFixed(2)}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <button
                        onClick={() => handleSendInvoice(brand)}
                        disabled={sendingInvoiceId === brand.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white text-xs font-medium transition-colors disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {sendingInvoiceId === brand.id
                          ? "Sending..."
                          : "Send Invoice"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </motion.div>
  );
}
