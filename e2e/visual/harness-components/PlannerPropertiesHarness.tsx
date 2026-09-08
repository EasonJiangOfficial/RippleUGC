"use client";
import { useState } from "react";
import { defaultPlannerConfig, type RowValues } from "@/lib/planner/properties";
import type { PlannerView } from "@/lib/planner/view-control";
import { PlannerPropertiesWorkspace } from "@/components/posts/PlannerPropertiesWorkspace";

export function PlannerPropertiesHarness() {
  const [config, setConfig] = useState(() => {
    const config = defaultPlannerConfig();
    config.properties = [{ id: "10000000-0000-4000-8000-000000000001", name: "Content tags", type: "tags", options: [{ id: "10000000-0000-4000-8000-000000000002", name: "Product demo", color: "#0a66ed" }, { id: "10000000-0000-4000-8000-000000000003", name: "Ready for review", color: "#10b981" }] }];
    config.table.visible.push(config.properties[0].id);
    config.board.visible.push(config.properties[0].id);
    return config;
  });
  const [values, setValues] = useState<Record<string, RowValues>>({ first: { [config.properties[0].id]: config.properties[0].options.map(o => o.id) } });
  const [view, setView] = useState<PlannerView>("list");
  const [message, setMessage] = useState("");
  return <div className="space-y-4 py-6"><h1 className="text-xl font-semibold">Planner properties — fixture data</h1><p className="text-sm text-themed-muted">Real components; in-memory saves only. No database or posting calls.</p><PlannerPropertiesWorkspace
    rows={[
      { id: "first", title: "Morning routine product demo", status: "EDITING", editorStatus: "IN_PROGRESS", scheduledAt: "2026-09-10T16:00:00Z", description: "A fresh take on the everyday routine. Share your favorite tip!", sortOrder: 2 },
      { id: "second", title: "Campaign launch behind the scenes", status: "FILMING", scheduledAt: "2026-09-11T16:00:00Z", description: "", sortOrder: 1 },
    ]}
    state={{ config, values, ready: true, error: null, saving: false, snapshotRevision: 0, reload: async () => {}, saveConfig: async next => { setConfig(next); return true; }, saveValue: async (postId, propertyId, value) => { setValues(previous => ({ ...previous, [postId]: { ...previous[postId], [propertyId]: value } })); return true; } }}
    view={view} onViewChange={setView} onRowClick={id => setMessage(`Open existing slideout: ${id}`)} onAdd={() => setMessage("Open existing add-row flow")} onStatusChange={(id, phase) => setMessage(`Existing status handler: ${id} ${phase}`)}
  /><p role="status">{message}</p></div>;
}
