"use client";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Server,
  Cloud,
  Mail,
  Zap,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

interface ServiceCost {
  name: string;
  category: "hosting" | "api" | "storage" | "email" | "revenue";
  monthlyCost: number | null;
  usage?: string;
  plan?: string;
  error?: string;
  isManual: boolean;
}

interface CostsData {
  services: ServiceCost[];
  summary: {
    totalMonthlyCost: number;
    totalRevenue: number;
    netProfit: number;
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
        <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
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
        <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-3" />
        <p className="text-sm text-red-400">{error}</p>
        <button onClick={fetchCosts} className="mt-3 text-xs text-blue-400 hover:text-blue-300">Retry</button>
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
        <GlassCard className="p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center">
              <TrendingUp className="w-5 h-5 text-emerald-500" />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Monthly Revenue</p>
              <p className="text-2xl font-bold text-emerald-500">${summary.totalRevenue.toFixed(2)}</p>
            </div>
          </div>
        </GlassCard>

        <GlassCard className="p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-red-500/10 flex items-center justify-center">
              <TrendingDown className="w-5 h-5 text-red-400" />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Monthly Costs</p>
              <p className="text-2xl font-bold text-red-400">${summary.totalMonthlyCost.toFixed(2)}</p>
            </div>
          </div>
        </GlassCard>

        <GlassCard className="p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${summary.netProfit >= 0 ? "bg-emerald-500/10" : "bg-red-500/10"}`}>
              <DollarSign className={`w-5 h-5 ${summary.netProfit >= 0 ? "text-emerald-500" : "text-red-400"}`} />
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wider">Net Profit</p>
              <p className={`text-2xl font-bold ${summary.netProfit >= 0 ? "text-emerald-500" : "text-red-400"}`}>
                {summary.netProfit >= 0 ? "+" : ""}${summary.netProfit.toFixed(2)}
              </p>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* Refresh button */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={fetchCosts}
          disabled={loading}
          className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Service breakdown by category */}
      {categoryOrder.map((cat) => {
        const catServices = grouped[cat];
        if (!catServices?.length) return null;
        const Icon = categoryIcons[cat] ?? Zap;

        return (
          <GlassCard key={cat} className="p-5">
            <div className="flex items-center gap-2 mb-4">
              <Icon className="w-4 h-4 text-themed-muted" />
              <h3 className="text-sm font-semibold text-themed uppercase tracking-wider">
                {categoryLabels[cat] ?? cat}
              </h3>
            </div>

            <div className="space-y-3">
              {catServices.map((service) => (
                <div
                  key={service.name}
                  className="flex items-start justify-between gap-4 py-2 border-b border-themed last:border-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-themed">{service.name}</span>
                      {service.plan && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 font-medium">
                          {service.plan}
                        </span>
                      )}
                      {service.error && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-500/10 text-red-400 font-medium flex items-center gap-0.5">
                          <AlertCircle className="w-2.5 h-2.5" />
                          Error
                        </span>
                      )}
                      {!service.error && !service.isManual && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 font-medium flex items-center gap-0.5">
                          <CheckCircle2 className="w-2.5 h-2.5" />
                          Live
                        </span>
                      )}
                    </div>
                    {service.usage && (
                      <p className="text-xs text-themed-dim mt-0.5">{service.usage}</p>
                    )}
                    {service.error && (
                      <p className="text-xs text-red-400/70 mt-0.5">{service.error}</p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    {service.monthlyCost !== null ? (
                      <span className={`text-sm font-semibold tabular-nums ${
                        service.category === "revenue" ? "text-emerald-500" : "text-themed"
                      }`}>
                        ${service.monthlyCost.toFixed(2)}
                        <span className="text-themed-dim font-normal">/mo</span>
                      </span>
                    ) : (
                      <span className="text-xs text-themed-dim">—</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </GlassCard>
        );
      })}
    </motion.div>
  );
}
