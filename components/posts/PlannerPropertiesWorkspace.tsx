"use client";
import { useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  List,
  CalendarDays,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/shadcn/button";
import { DEFAULT_COLOR } from "@/components/ui/ColorPicker";
import {
  groupPropertyRows,
  organizePropertyRows,
  propertyValue,
  type PropertyRow,
} from "@/lib/planner/properties";
import type { usePlannerProperties } from "@/lib/hooks/usePlannerProperties";
import type { PlannerView } from "@/lib/planner/view-control";
import { PlannerPropertyEditor, moveItem } from "./PlannerPropertyEditor";
import { PlannerPropertyOrganize } from "./PlannerPropertyOrganize";
import { PlannerPropertyCell, PropertyTag } from "./PlannerPropertyCell";
import { StatusPicker } from "./StatusPicker";
import {
  coerceCreativePhase,
  type CreativePhase,
} from "@/lib/planner/creative-phase";

export interface WorkspaceRow extends PropertyRow {
  title: string;
  thumbnail?: string | null;
  placeholder?: boolean;
  pending?: boolean;
}
export function PlannerPropertiesWorkspace({
  rows,
  state,
  view: layout,
  onViewChange,
  onRowClick,
  onAdd,
  onStatusChange,
  renderWorkflowCell,
}: {
  rows: WorkspaceRow[];
  state: ReturnType<typeof usePlannerProperties>;
  view: PlannerView;
  onViewChange: (view: PlannerView) => void;
  onRowClick: (id: string) => void;
  onAdd: () => void;
  onStatusChange: (id: string, phase: CreativePhase) => void;
  /** Existing planner controls retain their workflow guards and handlers. */
  renderWorkflowCell?: (row: WorkspaceRow, cell: "identity" | "date" | "workflow") => ReactNode;
}) {
  const [editor, setEditor] = useState<"properties" | "organize" | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [sourceGroup, setSourceGroup] = useState<string | null>(null);
  const { config, values, saving, saveConfig, saveValue } = state;
  const viewKey = layout === "board" ? "board" : "table";
  const view = config[viewKey];
  const sorted = organizePropertyRows(rows, config, view, values);
  const groups = groupPropertyRows(sorted, config, view, values);
  const visible = view.visible.filter(
    (id) => id !== "editorStatus" || rows.some((row) => row.editorStatus),
  );
  const statuses = [
    ...new Set([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
      ...rows.map((r) => r.status),
      ...rows.flatMap((r) => (r.editorStatus ? [r.editorStatus] : [])),
    ]),
  ];
  const move = (id: string, delta: number) => {
    const all = sorted.filter((r) => !r.placeholder).map((r) => r.id);
    const index = all.indexOf(id);
    void saveConfig({
      ...config,
      [viewKey]: { ...view, sorts: [], rowOrder: moveItem(all, index, delta) },
    });
  };
  const drop = async (targetId: string) => {
    if (!dragging || dragging === targetId || saving) return;
    const order = sorted
      .filter((r) => !r.placeholder && r.id !== dragging)
      .map((r) => r.id);
    const index = order.indexOf(targetId);
    if (index < 0) return;
    order.splice(index, 0, dragging);
    setDragging(null);
    await saveConfig({
      ...config,
      [viewKey]: { ...view, sorts: [], rowOrder: order },
    });
  };
  const dropIntoGroup = async (key: string) => {
    if (
      !dragging ||
      saving ||
      rows.find((row) => row.id === dragging)?.pending ||
      key === sourceGroup ||
      !view.groupBy
    )
      return;
    const rowId = dragging;
    setDragging(null);
    if (view.groupBy === "status") {
      onStatusChange(rowId, coerceCreativePhase(key));
      return;
    }
    const property = config.properties.find((p) => p.id === view.groupBy);
    if (!property || !["tags", "select"].includes(property.type)) return;
    const current = values[rowId]?.[property.id];
    const next =
      property.type === "select"
        ? key || null
        : !key
          ? []
          : [
              ...new Set([
                ...(Array.isArray(current)
                  ? current.filter((id) => id !== sourceGroup)
                  : []),
                ...(key ? [key] : []),
              ]),
            ];
    await saveValue(rowId, property.id, next);
  };
  const cell = (row: WorkspaceRow, id: string) => {
    const property = config.properties.find((p) => p.id === id);
    const value = propertyValue(row, id, values[row.id] ?? {});
    if (property)
      return row.placeholder ? (
        <span className="text-themed-dim">—</span>
      ) : (
        <PlannerPropertyCell
          property={property}
          value={value}
          saving={saving}
          onSave={(value) => saveValue(row.id, property.id, value)}
          onCreateOption={async (name) => {
            const option = {
              id: crypto.randomUUID(),
              name,
              color: DEFAULT_COLOR,
            };
            if (
              await saveConfig({
                ...config,
                properties: config.properties.map((p) =>
                  p.id === id ? { ...p, options: [...p.options, option] } : p,
                ),
              })
            ) {
              await saveValue(
                row.id,
                id,
                property.type === "select"
                  ? option.id
                  : [...(Array.isArray(value) ? value : []), option.id],
              );
            }
          }}
        />
      );
    if (id === "status")
      return (
        <StatusPicker
          current={coerceCreativePhase(row.status)}
          disabled={row.placeholder || row.pending || saving}
          onSelect={(phase) => onStatusChange(row.id, phase)}
        >
          <span>
            <PropertyTag
              name={String(value).replaceAll("_", " ")}
              color={config.statusColors[String(value)]}
            />
          </span>
        </StatusPicker>
      );
    if (id === "editorStatus")
      return value ? (
        <PropertyTag
          name={String(value).replaceAll("_", " ")}
          color={config.statusColors[String(value)]}
        />
      ) : null;
    if (id === "date")
      return renderWorkflowCell ? renderWorkflowCell(row, "date") : (
        <button
          type="button"
          className="text-left text-xs text-themed-muted underline decoration-dotted"
          aria-label={`Change date for ${row.title}`}
          onClick={() => onRowClick(row.id)}
        >
          {new Date(row.scheduledAt).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </button>
      );
    return (
      <button
        type="button"
        className="line-clamp-2 text-left text-sm text-themed-muted"
        onClick={() => onRowClick(row.id)}
      >
        {row.description || "Add caption…"}
      </button>
    );
  };
  const nameFor = (id: string) =>
    ({
      status: "Status",
      date: "Date",
      caption: "Caption",
      editorStatus: "Editor status",
    })[id] ??
    config.properties.find((p) => p.id === id)?.name ??
    id;
  const orderButtons = (row: WorkspaceRow) =>
    !row.placeholder && (
      <div className="flex">
        <Button
          variant="ghost"
          size="icon"
          disabled={saving || sorted.findIndex((r) => r.id === row.id) === 0}
          aria-label={`Move ${row.title} up`}
          onClick={() => move(row.id, -1)}
        >
          <ArrowUp className="h-3 w-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={
            saving ||
            sorted.findIndex((r) => r.id === row.id) === sorted.length - 1
          }
          aria-label={`Move ${row.title} down`}
          onClick={() => move(row.id, 1)}
        >
          <ArrowDown className="h-3 w-3" />
        </Button>
      </div>
    );
  const title = (row: WorkspaceRow) => renderWorkflowCell ? (
    <div className="min-w-0 space-y-1">
      {renderWorkflowCell(row, "identity")}
      {renderWorkflowCell(row, "workflow")}
    </div>
  ) : (
    <button
      type="button"
      className="flex min-w-0 items-center gap-2 text-left text-sm font-medium"
      onClick={() => onRowClick(row.id)}
    >
      {row.thumbnail && (
        <img
          src={row.thumbnail}
          alt=""
          className="h-12 w-9 shrink-0 rounded-md object-cover"
        />
      )}
      <span className="line-clamp-2">{row.title}</span>
    </button>
  );
  return (
    <section
      aria-label="Planner properties workspace"
      className="min-w-0 space-y-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-themed p-1">
          <Button
            variant={viewKey === "table" ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={viewKey === "table"}
            onClick={() => onViewChange("list")}
          >
            <List className="mr-1 h-4 w-4" />
            Table
          </Button>
          <Button
            variant={viewKey === "board" ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={viewKey === "board"}
            onClick={() => onViewChange("board")}
          >
            <Columns3 className="mr-1 h-4 w-4" />
            Boards
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onViewChange("calendar")}
          >
            <CalendarDays className="mr-1 h-4 w-4" />
            Calendar
          </Button>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => setEditor("organize")}
        >
          <SlidersHorizontal className="mr-1 h-4 w-4" />
          Organize
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => setEditor("properties")}
        >
          <Settings2 className="mr-1 h-4 w-4" />
          Properties
        </Button>
        <span aria-live="polite" className="text-xs text-themed-dim">
          {saving ? "Saving…" : `${sorted.length} rows`}
        </span>
      </div>
      {state.error && (
        <div
          role="alert"
          className="rounded-lg border border-themed p-3 text-sm"
        >
          {state.error}
          <Button
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void state.reload()}
          >
            Reload properties
          </Button>
        </div>
      )}
      <div
        className={
          viewKey === "board"
            ? "flex min-w-0 gap-3 overflow-x-auto pb-3"
            : "space-y-4"
        }
      >
        {groups.map((group) => (
          <section
            key={group.key}
            aria-label={group.name}
            onDragOver={(event) => {
              if (viewKey === "board") event.preventDefault();
            }}
            onDrop={(event) => {
              if (viewKey === "board") {
                event.preventDefault();
                void dropIntoGroup(group.key);
              }
            }}
            className={
              viewKey === "board"
                ? "w-72 shrink-0 space-y-2 rounded-xl bg-[var(--surface-secondary)] p-2"
                : "min-w-0 space-y-2"
            }
          >
            {view.groupBy && (
              <h3 className="flex items-center gap-2 px-1 text-sm font-medium">
                <PropertyTag
                  name={group.name.replaceAll("_", " ")}
                  color={group.color ?? config.statusColors[group.key]}
                />
                <span className="text-xs text-themed-dim">
                  {group.rows.length}
                </span>
              </h3>
            )}
            {viewKey === "board" ? (
              group.rows.map((row) => (
                <article
                  key={row.id}
                  draggable={!row.placeholder && !saving}
                  onDragStart={() => {
                    setDragging(row.id);
                    setSourceGroup(group.key);
                  }}
                  onDragEnd={() => setDragging(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (sourceGroup !== group.key)
                      void dropIntoGroup(group.key);
                    else void drop(row.id);
                  }}
                  className="space-y-2 rounded-xl border border-themed bg-[var(--surface)] p-3"
                >
                  {title(row)}
                  {visible
                    .filter((id) => id !== "editorStatus" || row.editorStatus)
                    .map((id) => (
                      <div key={id} className="min-w-0">
                        <span className="mb-0.5 block text-[10px] text-themed-dim">
                          {nameFor(id)}
                        </span>
                        {cell(row, id)}
                      </div>
                    ))}
                  {orderButtons(row)}
                </article>
              ))
            ) : (
              <div className="max-w-full overflow-x-auto rounded-xl border border-themed">
                <table className="w-full border-collapse text-left">
                  <thead className="bg-[var(--surface-secondary)]">
                    <tr>
                      <th className="min-w-48 p-3 text-xs font-medium">
                        Video
                      </th>
                      {visible.map((id) => (
                        <th
                          key={id}
                          className="min-w-36 p-3 text-xs font-medium"
                        >
                          {nameFor(id)}
                        </th>
                      ))}
                      <th className="p-3 text-xs font-medium">Order</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr
                        key={row.id}
                        className="border-t border-themed align-middle"
                        draggable={!row.placeholder && !saving}
                        onDragStart={() => setDragging(row.id)}
                        onDragEnd={() => setDragging(null)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          void drop(row.id);
                        }}
                      >
                        <td className="max-w-64 p-3">{title(row)}</td>
                        {visible.map((id) => (
                          <td key={id} className="max-w-72 p-3">
                            {cell(row, id)}
                          </td>
                        ))}
                        <td className="p-1">{orderButtons(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!group.rows.length && (
              <p className="px-2 py-4 text-xs text-themed-dim">
                No rows in this group
              </p>
            )}
          </section>
        ))}
      </div>
      {!sorted.length && (
        <p className="py-4 text-center text-sm text-themed-dim">
          No rows match this view. Adjust your filters or add a row.
        </p>
      )}
      <Button variant="outline" className="w-full" onClick={onAdd}>
        + Add row
      </Button>
      {editor === "properties" && (
        <PlannerPropertyEditor
          config={config}
          viewKey={viewKey}
          statuses={statuses}
          saving={saving}
          onSave={saveConfig}
          onClose={() => setEditor(null)}
        />
      )}
      {editor === "organize" && (
        <PlannerPropertyOrganize
          config={config}
          viewKey={viewKey}
          saving={saving}
          onSave={saveConfig}
          onClose={() => setEditor(null)}
        />
      )}
    </section>
  );
}
