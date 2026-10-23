"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import type { AdminTab } from "@/lib/admin/admin-tabs";
import { sectionForTab, type AdminSection } from "@/lib/admin/admin-navigation";

interface AdminNavProps {
  sections: readonly AdminSection[];
  activeTab: AdminTab;
  onSelect: (tab: AdminTab) => void;
  systemAlertCount?: number;
  systemAlertTone?: "danger" | "warning" | "muted";
}

export function AdminNav({ sections, activeTab, onSelect, systemAlertCount, systemAlertTone = "muted" }: AdminNavProps) {
  const activeSection = sectionForTab(activeTab)?.id;
  const selectedSection = sections.find((section) => section.id === activeSection) ?? sections[0];
  const [focusedSection, setFocusedSection] = useState(selectedSection?.id);
  const primaryRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const localRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => { setFocusedSection(selectedSection?.id); }, [selectedSection?.id]);

  const keyNav = (event: KeyboardEvent<HTMLButtonElement>, index: number, length: number, refs: { current: (HTMLButtonElement | null)[] }, select: (index: number) => void) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % length;
    else if (event.key === "ArrowLeft") next = (index - 1 + length) % length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = length - 1;
    else return;
    event.preventDefault();
    select(next);
    refs.current[next]?.focus();
  };

  if (!selectedSection) return null;
  const localTabs = selectedSection.tabs;
  const contentStart = localTabs.findIndex((tab) => tab.group);

  return (
    <nav aria-label="Admin navigation" className="min-w-0 space-y-3">
      <div role="tablist" aria-label="Admin sections" className="grid min-w-0 gap-1 rounded-lg border border-themed bg-[var(--surface)] p-1"
        style={{ gridTemplateColumns: `repeat(${sections.length}, minmax(0, 1fr))` }}>
        {sections.map((section, index) => {
          const selected = section.id === selectedSection.id;
          return <button key={section.id} ref={(node) => { primaryRefs.current[index] = node; }} type="button" role="tab"
            aria-selected={selected} aria-controls={selected && localTabs.length > 1 ? "admin-section-destinations" : undefined} tabIndex={focusedSection === section.id ? 0 : -1}
            onFocus={() => setFocusedSection(section.id)}
            onKeyDown={(event) => keyNav(event, index, sections.length, primaryRefs, (next) => onSelect(sections[next].tabs[0].id))}
            onClick={() => onSelect(section.tabs[0].id)}
            className={cn("relative min-h-11 min-w-0 rounded-md px-1 py-2 text-[11px] font-medium text-themed-muted transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] sm:min-h-9 sm:px-3 sm:text-control", selected && "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]")}
          >{section.label}{section.id === "platform" && !!systemAlertCount && <span className={cn("absolute right-0 top-0 rounded-sm px-0.5 text-[9px] leading-3 sm:static sm:ml-1.5 sm:px-1 sm:text-micro", systemAlertTone === "danger" ? "bg-[var(--danger-fill)] text-[var(--danger-fill-label)]" : systemAlertTone === "warning" ? "bg-[var(--warning-fill)] text-[var(--warning-fill-label)]" : "bg-[var(--surface-hover)] text-themed-muted")}>{systemAlertCount > 99 ? "99+" : systemAlertCount}</span>}</button>;
        })}
      </div>
      {selectedSection.id === "platform" && localTabs.length > 1 && (
        <div className="sm:hidden">
          <label htmlFor="admin-platform-destination" className="mb-1 block text-caption text-themed-muted">Platform destination</label>
          <select id="admin-platform-destination" value={activeTab} onChange={(event) => onSelect(event.target.value as AdminTab)}
            className="min-h-11 w-full rounded-md border border-themed bg-[var(--surface)] px-3 text-control text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]">
            {localTabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
          </select>
        </div>
      )}
      {localTabs.length > 1 && <div id="admin-section-destinations" role="tablist" aria-label={`${selectedSection.label} destinations`}
        className={cn("flex min-w-0 flex-wrap gap-1 border-b border-themed pb-2", selectedSection.id === "platform" && "hidden sm:flex")}>
        {localTabs.map((tab, index) => <div key={tab.id} className="flex items-center gap-1">
          {index === contentStart && <span aria-hidden className="mx-1 h-5 w-px bg-[var(--glass-border)]" />}
          <button ref={(node) => { localRefs.current[index] = node; }} type="button" role="tab" aria-selected={tab.id === activeTab}
            tabIndex={tab.id === activeTab ? 0 : -1}
            onKeyDown={(event) => keyNav(event, index, localTabs.length, localRefs, (next) => onSelect(localTabs[next].id))}
            onClick={() => onSelect(tab.id)}
            className={cn("text-control min-h-10 rounded-md px-3 py-1.5 whitespace-nowrap text-themed-muted transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] sm:min-h-8", tab.id === activeTab && "bg-[var(--surface-secondary)] text-themed")}
          >{tab.label}</button>
        </div>)}
      </div>}
    </nav>
  );
}
