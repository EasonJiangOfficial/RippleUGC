"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { ColorPickerPopover, DEFAULT_COLOR } from "@/components/ui/ColorPicker";
import {
  BUILTIN_PROPERTIES,
  PROPERTY_TYPES,
  plannerConfigSchema,
  removeProperty,
  type PlannerConfig,
  type PropertyView,
} from "@/lib/planner/properties";

export function PropertySelect({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  label: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function moveItem<T>(items: T[], index: number, delta: number): T[] {
  if (index + delta < 0 || index + delta >= items.length) return items;
  const next = [...items];
  [next[index], next[index + delta]] = [next[index + delta], next[index]];
  return next;
}
function OrderButtons({
  name,
  index,
  length,
  move,
}: {
  name: string;
  index: number;
  length: number;
  move: (delta: number) => void;
}) {
  return (
    <div className="flex shrink-0">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Move ${name} up`}
        disabled={!index}
        onClick={() => move(-1)}
      >
        <ArrowUp className="h-3 w-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Move ${name} down`}
        disabled={index === length - 1}
        onClick={() => move(1)}
      >
        <ArrowDown className="h-3 w-3" />
      </Button>
    </div>
  );
}
export function PlannerPropertyEditor({
  config,
  viewKey,
  statuses,
  saving,
  onSave,
  onClose,
}: {
  config: PlannerConfig;
  viewKey: "table" | "board";
  statuses: string[];
  saving: boolean;
  onSave: (next: PlannerConfig) => Promise<boolean>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => structuredClone(config));
  // Keep the save closure belonging to the snapshot this draft edits.
  const [saveDraft] = useState(() => onSave);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<string>("tags");
  const view = draft[viewKey];
  const setView = (next: PropertyView) =>
    setDraft({ ...draft, [viewKey]: next });
  const fields = [...BUILTIN_PROPERTIES, ...draft.properties];
  const ordered = [
    ...view.visible,
    ...fields.map((p) => p.id).filter((id) => !view.visible.includes(id)),
  ];
  const save = async () => {
    const parsed = plannerConfigSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    if (await saveDraft(parsed.data)) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Properties</DialogTitle>
          <DialogDescription>
            Customize your planner fields. Hidden fields still keep their data.
            Deleting a custom property removes its values from all your rows.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={saving} className="min-w-0 space-y-6">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">
              Visible in {viewKey === "table" ? "table" : "boards"}
            </h3>
            {ordered.map((id) => {
              const field = fields.find((p) => p.id === id)!;
              const index = view.visible.indexOf(id);
              return (
                <div key={id} className="flex items-center gap-2">
                  <label className="flex flex-1 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={index >= 0}
                      onChange={(e) =>
                        setView({
                          ...view,
                          visible: e.target.checked
                            ? [...view.visible, id]
                            : view.visible.filter((v) => v !== id),
                        })
                      }
                    />
                    {field.name}
                    {id === "editorStatus" && (
                      <span className="text-xs text-themed-dim">
                        Only while editing
                      </span>
                    )}
                  </label>
                  {index >= 0 && (
                    <OrderButtons
                      name={field.name}
                      index={index}
                      length={view.visible.length}
                      move={(delta) =>
                        setView({
                          ...view,
                          visible: moveItem(view.visible, index, delta),
                        })
                      }
                    />
                  )}
                </div>
              );
            })}
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Custom properties</h3>
            {draft.properties.map((property, index) => {
              const change = (patch: Partial<typeof property>) =>
                setDraft({
                  ...draft,
                  properties: draft.properties.map((p) =>
                    p.id === property.id ? { ...p, ...patch } : p,
                  ),
                });
              return (
                <div
                  key={property.id}
                  className="space-y-2 rounded-xl border border-themed p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="Property name"
                      value={property.name}
                      onChange={(e) => change({ name: e.target.value })}
                      className="min-w-0 flex-1"
                    />
                    <span className="text-xs text-themed-dim">
                      {property.type}
                    </span>
                    <OrderButtons
                      name={property.name}
                      index={index}
                      length={draft.properties.length}
                      move={(delta) =>
                        setDraft({
                          ...draft,
                          properties: moveItem(draft.properties, index, delta),
                        })
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${property.name}`}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete ${property.name} and its values on every row? Videos and schedules will not be deleted.`,
                          )
                        )
                          setDraft(removeProperty(draft, property.id));
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  {property.options.map((option, i) => (
                    <div key={option.id} className="flex items-center gap-2">
                      <ColorPickerPopover
                        value={option.color}
                        ariaLabel={`Color for ${option.name}`}
                        idPrefix={`option-${option.id}`}
                        onChange={(color) =>
                          change({
                            options: property.options.map((o) =>
                              o.id === option.id ? { ...o, color } : o,
                            ),
                          })
                        }
                      />
                      <Input
                        aria-label="Tag name"
                        value={option.name}
                        onChange={(e) =>
                          change({
                            options: property.options.map((o) =>
                              o.id === option.id
                                ? { ...o, name: e.target.value }
                                : o,
                            ),
                          })
                        }
                      />
                      <OrderButtons
                        name={option.name}
                        index={i}
                        length={property.options.length}
                        move={(delta) =>
                          change({
                            options: moveItem(property.options, i, delta),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete tag ${option.name}`}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Remove ${option.name} from all rows?`,
                            )
                          )
                            change({
                              options: property.options.filter(
                                (o) => o.id !== option.id,
                              ),
                            });
                        }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                  {["tags", "select"].includes(property.type) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        change({
                          options: [
                            ...property.options,
                            {
                              id: crypto.randomUUID(),
                              name: `Option ${property.options.length + 1}`,
                              color: DEFAULT_COLOR,
                            },
                          ],
                        })
                      }
                    >
                      <Plus className="mr-1 h-3 w-3" />
                      Add option
                    </Button>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap gap-2">
              <Input
                aria-label="New property name"
                placeholder="Property name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="min-w-40 flex-1"
              />
              <div className="w-36">
                <PropertySelect
                  label="New property type"
                  value={newType}
                  onChange={setNewType}
                  options={PROPERTY_TYPES.map((type) => ({
                    value: type,
                    label: type === "tags" ? "Multi-select tags" : type,
                  }))}
                />
              </div>
              <Button
                variant="outline"
                disabled={!newName.trim()}
                onClick={() => {
                  const id = crypto.randomUUID();
                  setDraft({
                    ...draft,
                    properties: [
                      ...draft.properties,
                      {
                        id,
                        name: newName.trim(),
                        type: newType as (typeof PROPERTY_TYPES)[number],
                        options: [],
                      },
                    ],
                    [viewKey]: { ...view, visible: [...view.visible, id] },
                  });
                  setNewName("");
                }}
              >
                Add property
              </Button>
            </div>
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Status colors</h3>
            <p className="text-xs text-themed-dim">
              Colors are visual only. Posting and editing rules stay the same.
            </p>
            <div className="flex flex-wrap gap-3">
              {statuses.map((status) => (
                <label key={status} className="flex items-center gap-2 text-xs">
                  <ColorPickerPopover
                    value={draft.statusColors[status] ?? DEFAULT_COLOR}
                    ariaLabel={`Color for ${status}`}
                    idPrefix={`status-${status}`}
                    onChange={(color) =>
                      setDraft({
                        ...draft,
                        statusColors: {
                          ...draft.statusColors,
                          [status]: color,
                        },
                      })
                    }
                  />
                  {status.replaceAll("_", " ")}
                </label>
              ))}
            </div>
          </section>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-[var(--color-danger)]">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save properties"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
