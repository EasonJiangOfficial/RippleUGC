"use client";
import { useState } from "react";
import { Button } from "@/components/shadcn/button";
import { Input } from "@/components/shadcn/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shadcn/dialog";
import {
  BUILTIN_PROPERTIES,
  type PlannerConfig,
  type PropertyFilter,
  type PropertyView,
} from "@/lib/planner/properties";
import { moveItem, PropertySelect } from "./PlannerPropertyEditor";

export function PlannerPropertyOrganize({
  config,
  viewKey,
  saving,
  onSave,
  onClose,
}: {
  config: PlannerConfig;
  viewKey: "table" | "board";
  saving: boolean;
  onSave: (config: PlannerConfig) => Promise<boolean>;
  onClose: () => void;
}) {
  const [view, setView] = useState<PropertyView>(() =>
    structuredClone(config[viewKey]),
  );
  const [baseConfig] = useState(config);
  const [saveDraft] = useState(() => onSave);
  const fields = [...BUILTIN_PROPERTIES, ...config.properties];
  const options = fields.map((p) => ({ value: p.id, label: p.name }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            Organize {viewKey === "table" ? "table" : "boards"}
          </DialogTitle>
          <DialogDescription>
            These settings affect only this view. Your other views and posting
            times stay unchanged.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={saving} className="min-w-0 space-y-5">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Group</h3>
            <PropertySelect
              label="Group by property"
              value={view.groupBy ?? "none"}
              options={[{ value: "none", label: "No grouping" }, ...options]}
              onChange={(value) =>
                setView({ ...view, groupBy: value === "none" ? null : value })
              }
            />
            <PropertySelect
              label="Group order"
              value={view.groupOrder}
              options={[
                { value: "custom", label: "Custom option order" },
                { value: "asc", label: "Ascending" },
                { value: "desc", label: "Descending" },
              ]}
              onChange={(value) =>
                setView({
                  ...view,
                  groupOrder: value as PropertyView["groupOrder"],
                })
              }
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={view.hideEmptyGroups}
                onChange={(e) =>
                  setView({ ...view, hideEmptyGroups: e.target.checked })
                }
              />
              Hide empty groups
            </label>
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Sort</h3>
            <Button
              variant="outline"
              size="sm"
              aria-pressed={view.sorts.length === 0}
              onClick={() => setView({ ...view, sorts: [] })}
            >
              Custom row order
            </Button>
            <p className="text-xs text-themed-dim">
              With no sort, move rows to set a custom order. Tag sorts follow
              the option order in Properties.
            </p>
            {view.sorts.map((sort, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <div className="min-w-32 flex-1">
                  <PropertySelect
                    label={`Sort property ${i + 1}`}
                    value={sort.propertyId}
                    options={options}
                    onChange={(propertyId) =>
                      setView({
                        ...view,
                        sorts: view.sorts.map((s, j) =>
                          j === i ? { ...s, propertyId } : s,
                        ),
                      })
                    }
                  />
                </div>
                <div className="w-36">
                  <PropertySelect
                    label={`Sort direction ${i + 1}`}
                    value={sort.direction}
                    options={[
                      { value: "asc", label: "Ascending" },
                      { value: "desc", label: "Descending" },
                    ]}
                    onChange={(direction) =>
                      setView({
                        ...view,
                        sorts: view.sorts.map((s, j) =>
                          j === i
                            ? { ...s, direction: direction as "asc" | "desc" }
                            : s,
                        ),
                      })
                    }
                  />
                </div>
                <Button
                  variant="ghost"
                  disabled={!i}
                  onClick={() =>
                    setView({ ...view, sorts: moveItem(view.sorts, i, -1) })
                  }
                >
                  Earlier
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    setView({
                      ...view,
                      sorts: view.sorts.filter((_, j) => j !== i),
                    })
                  }
                >
                  Remove
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              disabled={view.sorts.length >= 10}
              onClick={() =>
                setView({
                  ...view,
                  sorts: [
                    ...view.sorts,
                    { propertyId: "date", direction: "asc" },
                  ],
                })
              }
            >
              Add sort
            </Button>
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Filter</h3>
            <PropertySelect
              label="Combine filters"
              value={view.filterMode}
              options={[
                { value: "and", label: "Match all filters" },
                { value: "or", label: "Match any filter" },
              ]}
              onChange={(filterMode) =>
                setView({ ...view, filterMode: filterMode as "and" | "or" })
              }
            />
            {view.filters.map((filter, i) => {
              const property = config.properties.find(
                (p) => p.id === filter.propertyId,
              );
              const type =
                property?.type ??
                fields.find((p) => p.id === filter.propertyId)?.type;
              const change = (patch: Partial<PropertyFilter>) =>
                setView({
                  ...view,
                  filters: view.filters.map((f, j) =>
                    i === j ? { ...f, ...patch } : f,
                  ),
                });
              return (
                <div
                  key={i}
                  className="space-y-2 rounded-lg border border-themed p-2"
                >
                  <div className="flex gap-2">
                    <PropertySelect
                      label={`Filter property ${i + 1}`}
                      value={filter.propertyId}
                      options={options}
                      onChange={(propertyId) =>
                        change({ propertyId, operator: "is", value: "" })
                      }
                    />
                    <PropertySelect
                      label={`Filter operator ${i + 1}`}
                      value={filter.operator}
                      options={[
                        { value: "is", label: "Is" },
                        { value: "isNot", label: "Is not" },
                        { value: "contains", label: "Contains" },
                        { value: "notContains", label: "Does not contain" },
                        { value: "empty", label: "Is empty" },
                        { value: "notEmpty", label: "Is not empty" },
                        ...(["date", "number"].includes(type ?? "")
                          ? [
                              {
                                value: "before",
                                label:
                                  type === "number" ? "Less than" : "Before",
                              },
                              {
                                value: "after",
                                label:
                                  type === "number" ? "Greater than" : "After",
                              },
                            ]
                          : []),
                      ]}
                      onChange={(operator) =>
                        change({
                          operator: operator as PropertyFilter["operator"],
                        })
                      }
                    />
                  </div>
                  {!["empty", "notEmpty"].includes(filter.operator) &&
                    (property?.options.length ? (
                      <PropertySelect
                        label={`Filter value ${i + 1}`}
                        value={String(filter.value) || "pick"}
                        options={[
                          { value: "pick", label: "Choose option" },
                          ...property.options.map((o) => ({
                            value: o.id,
                            label: o.name,
                          })),
                        ]}
                        onChange={(value) =>
                          change({ value: value === "pick" ? "" : value })
                        }
                      />
                    ) : type === "checkbox" ? (
                      <PropertySelect
                        label={`Filter value ${i + 1}`}
                        value={String(filter.value || false)}
                        options={[
                          { value: "true", label: "Checked" },
                          { value: "false", label: "Unchecked" },
                        ]}
                        onChange={(value) =>
                          change({ value: value === "true" })
                        }
                      />
                    ) : (
                      <Input
                        aria-label={`Filter value ${i + 1}`}
                        type={
                          type === "number"
                            ? "number"
                            : type === "date"
                              ? "date"
                              : "text"
                        }
                        value={String(filter.value)}
                        onChange={(e) =>
                          change({
                            value:
                              type === "number" && e.target.value !== ""
                                ? Number(e.target.value)
                                : e.target.value,
                          })
                        }
                      />
                    ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setView({
                        ...view,
                        filters: view.filters.filter((_, j) => i !== j),
                      })
                    }
                  >
                    Remove filter
                  </Button>
                </div>
              );
            })}
            <Button
              variant="outline"
              size="sm"
              disabled={view.filters.length >= 20}
              onClick={() =>
                setView({
                  ...view,
                  filters: [
                    ...view.filters,
                    { propertyId: "caption", operator: "contains", value: "" },
                  ],
                })
              }
            >
              Add filter
            </Button>
          </section>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={saving}
            onClick={async () => {
              if (await saveDraft({ ...baseConfig, [viewKey]: view }))
                onClose();
            }}
          >
            Save view
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
