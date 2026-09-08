"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  defaultPlannerConfig,
  plannerConfigSchema,
  prunePropertyValues,
  type PlannerConfig,
  type PropertyValue,
  type RowValues,
} from "@/lib/planner/properties";

export function usePlannerProperties(postIds: string[]) {
  const [config, setConfig] = useState(defaultPlannerConfig);
  const [values, setValues] = useState<Record<string, RowValues>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const revision = useRef(0);
  const busy = useRef(false);
  const epoch = useRef(0);
  const idsKey = [...new Set(postIds)].sort().join(",");
  const reload = useCallback(async () => {
    const current = ++epoch.current;
    try {
      const ids = idsKey ? idsKey.split(",") : [];
      const chunks = Array.from(
        { length: Math.max(1, Math.ceil(ids.length / 200)) },
        (_, i) => ids.slice(i * 200, (i + 1) * 200),
      );
      const results: {
        revision: number;
        config: PlannerConfig;
        values: Record<string, RowValues>;
      }[] = [];
      for (const chunk of chunks) {
        const query = new URLSearchParams(chunk.map((id) => ["postId", id]));
        const response = await fetch(`/api/planner/properties?${query}`, {
          cache: "no-store",
        });
        if (!response.ok)
          throw new Error(
            "Could not load planner properties. Your posts are unchanged.",
          );
        results.push(await response.json());
      }
      if (current !== epoch.current) return;
      if (results.some((r) => r.revision !== results[0].revision))
        throw new Error("Properties changed while loading. Please retry.");
      setConfig(plannerConfigSchema.parse(results[0].config));
      setValues(Object.assign({}, ...results.map((r) => r.values)));
      revision.current = results[0].revision;
      setSnapshotRevision(results[0].revision);
      setReady(true);
      setError(null);
    } catch (e) {
      if (current === epoch.current)
        setError(e instanceof Error ? e.message : "Could not load properties");
    }
  }, [idsKey]);
  useEffect(() => {
    void reload();
    return () => {
      epoch.current++;
    };
  }, [reload]);
  const save = useCallback(
    async (body: object, expectedRevision = revision.current) => {
      if (busy.current || !ready) return false;
      busy.current = true;
      setSaving(true);
      ++epoch.current;
      try {
        const response = await fetch("/api/planner/properties", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, revision: expectedRevision }),
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || "Could not save properties");
        const next = plannerConfigSchema.parse(data.config);
        // A read started while this write was in flight may hold the old
        // snapshot. It must not overwrite the acknowledged write afterward.
        ++epoch.current;
        revision.current = data.revision;
        setSnapshotRevision(data.revision);
        setConfig(next);
        setValues((previous) =>
          Object.fromEntries(
            Object.entries({
              ...previous,
              ...(data.postId ? { [data.postId]: data.values } : {}),
            }).map(([id, row]) => [
              id,
              prunePropertyValues(next.properties, row as RowValues),
            ]),
          ),
        );
        setError(null);
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save properties");
        return false;
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [ready],
  );
  return {
    config,
    values,
    ready,
    error,
    saving,
    reload,
    snapshotRevision,
    saveConfig: (next: PlannerConfig, expectedRevision = snapshotRevision) =>
      save({ action: "configure", config: next }, expectedRevision),
    saveValue: (postId: string, propertyId: string, value: PropertyValue) =>
      save({ action: "value", postId, propertyId, value }),
  };
}
