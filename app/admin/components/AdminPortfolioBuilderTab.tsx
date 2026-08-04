"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Activity, ImageIcon, LayoutGrid, Settings } from "lucide-react";
import OverviewSection from "./portfolio-builder/OverviewSection";
import SettingsSection from "./portfolio-builder/SettingsSection";
import BrandLibrarySection from "./portfolio-builder/BrandLibrarySection";
import PortfolioListSection from "./portfolio-builder/PortfolioListSection";

type Section = "overview" | "portfolios" | "brands" | "settings";

const SECTIONS: { id: Section; label: string; icon: React.ComponentType<React.SVGProps<SVGSVGElement>> }[] = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "portfolios", label: "Portfolios", icon: LayoutGrid },
  { id: "brands", label: "Brand library", icon: ImageIcon },
  { id: "settings", label: "Settings", icon: Settings },
];

/**
 * Portfolio Builder admin dashboard — consolidates monitoring, settings, the
 * brand-logo library + auto-ingest review, and the portfolio list / detail /
 * regenerate flow into a single admin tab.
 */
export default function AdminPortfolioBuilderTab() {
  const [section, setSection] = useState<Section>("overview");

  return (
    <motion.div
      key="portfolio-builder"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {/* Section switcher */}
      <div className="flex flex-wrap gap-1 rounded-xl surface-secondary p-1">
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition-all ${
                section === s.id
                  ? "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--color-primary)]"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Icon className="h-4 w-4" />
              {s.label}
            </button>
          );
        })}
      </div>

      {section === "overview" && <OverviewSection />}
      {section === "portfolios" && <PortfolioListSection />}
      {section === "brands" && <BrandLibrarySection />}
      {section === "settings" && <SettingsSection />}
    </motion.div>
  );
}
