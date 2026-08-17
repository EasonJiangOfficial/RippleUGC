"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import AdminCostsPerUserSection from "./costs/AdminCostsPerUserSection";
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Server,
  Cloud,
  Mail,
  Zap,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Pencil,
  Check,
  X,
  Plus,
  Trash2,
} from "lucide-react";
interface ServiceCost {
  name: string;
  category: "hosting" | "api" | "storage" | "email" | "revenue";
  monthlyCost: number | null;
  usage?: string;
  plan?: string;
  error?: string;
  isManual: boolean;
  editable?: boolean;
  custom?: boolean;
  frequency?: "monthly" | "oneTime";
}

interface EditingState {
  monthlyCost: string;
  usage: string;
  plan: string;
}

interface CostsData {
  services: ServiceCost[];
  summary: {
    totalMonthlyCost: number;
    totalRevenue: number;
    netProfit: number;
    totalOneTimeCost?: number;
    totalOneTimeRevenue?: number;
  };
}

const categoryIcons: Record<string, typeof Server> = {
  hosting: Server,
  api: Zap,
  storage: Cloud,
  email: Mail,
  revenue: DollarSign,
};

const categoryLabels: Record<string, string> = {
  hosting: "Hosting & Infrastructure",
  api: "APIs & Services",
  storage: "Storage",
  email: "Email",
  revenue: "Revenue",
};

export default function AdminCostsTab() {
  const [data, setData] = useState<CostsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingService, setEditingService] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditingState>({ monthlyCost: "", usage: "", plan: "" });
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addForm, setAddForm] = useState({ name: "", monthlyCost: "", category: "api", frequency: "monthly" });

  const addExpense = async () => {
    const cost = parseFloat(addForm.monthlyCost);
    if (!addForm.name.trim() || isNaN(cost) || cost < 0) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/costs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: addForm.name.trim(), monthlyCost: cost, category: addForm.category, frequency: addForm.frequency }),
      });
      if (!res.ok) throw new Error("Add failed");
      setAdding(false);
      setAddForm({ name: "", monthlyCost: "", category: "api", frequency: "monthly" });
      await fetchCosts();
    } catch {/* keep form open on failure */} finally {
      setSaving(false);
    }
  };

  const deleteExpense = async (name: string) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/costs?name=${encodeURIComponent(name)}`, { method: "DELETE" });
      if (res.ok) await fetchCosts();
    } finally {
      setSaving(false);
    }
  };

  const startEditing = (service: ServiceCost) => {
    setEditingService(service.name);
    setEditForm({
      monthlyCost: String(service.monthlyCost ?? 0),
      usage: service.usage ?? "",
      plan: service.plan ?? "",
    });
  };

  const cancelEditing = () => {
    setEditingService(null);
  };

  const saveEdit = async () => {
    if (!editingService) return;
    const cost = parseFloat(editForm.monthlyCost);
    if (isNaN(cost) || cost < 0) return;

    setSaving(true);
    try {
      const res = await fetch("/api/admin/costs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editingService,
          monthlyCost: cost,
          usage: editForm.usage || undefined,
          plan: editForm.plan || undefined,
        }),
      });
      if (!res.ok) throw new Error("Save failed");
      setEditingService(null);
      await fetchCosts();
    } catch {
      // Stay in edit mode on failure
    } finally {
      setSaving(false);
    }
  };

  const fetchCosts = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/costs");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch costs");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchCosts(); }, []);

  if (loading) {
    return (
      <motion.div
        key="costs"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        className="flex items-center justify-center py-20"
      >
        <RippleLoader variant="inline" />
      </motion.div>
    );
  }

  if (error) {
    return (
      <motion.div
        key="costs"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        className="text-center py-20"
      >
        <AlertCircle className="w-8 h-8 text-[var(--color-danger)] mx-auto mb-3" />
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
        <button onClick={fetchCosts} className="mt-3 text-xs text-[var(--link)] hover:text-[var(--loud-link)]">Retry</button>
      </motion.div>
    );
  }

  if (!data) return null;

  const { services, summary } = data;

  // Group services by category
  const grouped = services.reduce<Record<string, ServiceCost[]>>((acc, s) => {
    const arr = acc[s.category] ?? [];
    return { ...acc, [s.category]: [...arr, s] };
  }, {});

  const categoryOrder = ["revenue", "hosting", "api", "storage", "email"];

  return (
    <motion.div
      key="costs"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -12 }}
      className="space-y-6"
    >
      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-[var(--surface-secondary)] flex items-center justify-center">
              <TrendingUp className="w-5 h-5 text-[var(--color-success)]" />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Monthly Revenue</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-[var(--color-success)]">${summary.totalRevenue.toFixed(2)}</p>
              {!!summary.totalOneTimeRevenue && (
                <p className="text-[10px] font-mono tabular-nums text-themed-dim">+ ${summary.totalOneTimeRevenue.toFixed(2)} one-time</p>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-[var(--surface-secondary)] flex items-center justify-center">
              <TrendingDown className="w-5 h-5 text-[var(--color-danger)]" />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Monthly Costs</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-[var(--color-danger)]">${summary.totalMonthlyCost.toFixed(2)}</p>
              {!!summary.totalOneTimeCost && (
                <p className="text-[10px] font-mono tabular-nums text-themed-dim">+ ${summary.totalOneTimeCost.toFixed(2)} one-time</p>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-[var(--surface-secondary)] flex items-center justify-center">
              <DollarSign className={`w-5 h-5 ${summary.netProfit >= 0 ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`} />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Net Profit</p>
              <p className={`text-2xl font-bold font-mono tabular-nums ${summary.netProfit >= 0 ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}>
                {summary.netProfit >= 0 ? "+" : ""}${summary.netProfit.toFixed(2)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Add custom expense + refresh */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-medium text-[var(--link)] hover:text-[var(--loud-link)] transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> Add line (expense or revenue)
          </button>
          <button
            type="button"
            onClick={fetchCosts}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors"
          >
            {loading ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Refreshing" size={14} />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Refresh
          </button>
        </div>
        {adding && (
          <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <input
                type="text"
                value={addForm.name}
                onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                placeholder="Name (e.g. Domain, Contractor, Sponsor deal)"
                className="sm:col-span-2 w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed placeholder:text-themed/30 focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                value={addForm.monthlyCost}
                onChange={(e) => setAddForm({ ...addForm, monthlyCost: e.target.value })}
                placeholder="$/mo"
                className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed placeholder:text-themed/30 focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50"
              />
              <Select value={addForm.category || "__empty__"} onValueChange={(v) => setAddForm({ ...addForm, category: v })}>
                <SelectTrigger className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="api">Expense · API</SelectItem>
                <SelectItem value="hosting">Expense · Hosting</SelectItem>
                <SelectItem value="storage">Expense · Storage</SelectItem>
                <SelectItem value="email">Expense · Email</SelectItem>
                <SelectItem value="revenue">Revenue</SelectItem>
                              </SelectContent>
              </Select>
              <Select value={addForm.frequency || "__empty__"} onValueChange={(v) => setAddForm({ ...addForm, frequency: v })}>
                <SelectTrigger className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="monthly">Monthly</SelectItem>
                <SelectItem value="oneTime">One-time</SelectItem>
                              </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={addExpense}
                disabled={saving || !addForm.name.trim() || !addForm.monthlyCost}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--accent-fill)] hover:bg-[var(--accent-fill)] text-[var(--accent-fill-label)] disabled:opacity-50 transition-colors"
              >
                {saving ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Saving" size={12} />
                ) : (
                  <Check className="w-3 h-3" />
                )}
                Add
              </button>
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-themed-muted hover:text-themed border border-themed transition-colors"
              >
                <X className="w-3 h-3" /> Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Per-user usage-based cost dashboard (metering + cost model) */}
      <AdminCostsPerUserSection />

      {/* Service breakdown by category */}
      {categoryOrder.map((cat) => {
        const catServices = grouped[cat];
        if (!catServices?.length) return null;
        const Icon = categoryIcons[cat] ?? Zap;

        return (
          <div key={cat} className="rounded-xl border border-themed bg-[var(--surface)] p-5">
            <div className="flex items-center gap-2 mb-4">
              <Icon className="w-4 h-4 text-themed-muted" />
              <h3 className="text-sm font-semibold text-themed uppercase tracking-wider">
                {categoryLabels[cat] ?? cat}
              </h3>
            </div>

            <div className="space-y-3">
              {catServices.map((service) => {
                const isEditing = editingService === service.name;

                return isEditing ? (
                  <div key={service.name} className="py-2 border-b border-themed last:border-0 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-themed">{service.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)] font-medium">
                        Editing
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[10px] text-themed-dim uppercase tracking-wider block mb-1">Cost/mo ($)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={editForm.monthlyCost}
                          onChange={(e) => setEditForm({ ...editForm, monthlyCost: e.target.value })}
                          className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-themed-dim uppercase tracking-wider block mb-1">Plan</label>
                        <input
                          type="text"
                          value={editForm.plan}
                          onChange={(e) => setEditForm({ ...editForm, plan: e.target.value })}
                          placeholder="e.g. Pro"
                          className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed placeholder:text-themed/30 focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-themed-dim uppercase tracking-wider block mb-1">Usage note</label>
                        <input
                          type="text"
                          value={editForm.usage}
                          onChange={(e) => setEditForm({ ...editForm, usage: e.target.value })}
                          placeholder="e.g. Free tier"
                          className="w-full surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed placeholder:text-themed/30 focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/50"
                        />
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={saveEdit}
                        disabled={saving}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--accent-fill)] hover:bg-[var(--accent-fill)] text-[var(--accent-fill-label)] disabled:opacity-50 transition-colors"
                      >
                        {saving ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Saving" size={12} />
                ) : (
                  <Check className="w-3 h-3" />
                )}
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditing}
                        disabled={saving}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-themed-muted hover:text-themed border border-themed transition-colors"
                      >
                        <X className="w-3 h-3" />
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    key={service.name}
                    className="flex items-start justify-between gap-4 py-2 border-b border-themed last:border-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-themed">{service.name}</span>
                        {service.plan && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)] font-medium">
                            {service.plan}
                          </span>
                        )}
                        {service.error && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)] font-medium flex items-center gap-0.5">
                            <AlertCircle className="w-2.5 h-2.5" />
                            Error
                          </span>
                        )}
                        {!service.error && !service.isManual && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)] font-medium flex items-center gap-0.5">
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            Live
                          </span>
                        )}
                        {service.editable && (
                          <button
                            type="button"
                            onClick={() => startEditing(service)}
                            className="text-themed-dim hover:text-[var(--link)] transition-colors"
                            title="Edit cost"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                        {service.custom && (
                          <button
                            type="button"
                            onClick={() => deleteExpense(service.name)}
                            disabled={saving}
                            className="text-themed-dim hover:text-[var(--color-danger)] transition-colors disabled:opacity-50"
                            title="Delete expense"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {service.usage && (
                        <p className="text-xs text-themed-dim mt-0.5">{service.usage}</p>
                      )}
                      {service.error && (
                        <p className="text-xs text-[var(--color-danger)]/70 mt-0.5">{service.error}</p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      {service.monthlyCost !== null ? (
                        <span className={`text-sm font-semibold font-mono tabular-nums ${
                          service.category === "revenue" ? "text-[var(--color-success)]" : "text-themed"
                        }`}>
                          ${service.monthlyCost.toFixed(2)}
                          <span className="text-themed-dim font-normal">{service.frequency === "oneTime" ? " one-time" : "/mo"}</span>
                        </span>
                      ) : (
                        <span className="text-xs text-themed-dim">-</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </motion.div>
  );
}
