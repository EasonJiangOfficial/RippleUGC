"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/shadcn/button";
import { Input } from "@/components/shadcn/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/shadcn/popover";
import type { PlannerProperty, PropertyValue } from "@/lib/planner/properties";

export function PropertyTag({ name, color }: { name: string; color?: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-0.5 text-xs text-themed">
      <span
        aria-hidden
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: color ?? "var(--color-primary)" }}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
export function PlannerPropertyCell({
  property,
  value,
  saving,
  onSave,
  onCreateOption,
}: {
  property: PlannerProperty;
  value: PropertyValue;
  saving: boolean;
  onSave: (value: PropertyValue) => Promise<boolean>;
  onCreateOption: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(String(value ?? ""));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => setDraft(String(value ?? "")), [value]);
  if (property.type === "checkbox")
    return (
      <input
        aria-label={property.name}
        type="checkbox"
        disabled={saving}
        checked={value === true}
        onChange={(e) => void onSave(e.target.checked)}
        className="h-4 w-4"
      />
    );
  if (["tags", "select"].includes(property.type)) {
    const selected = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? [value]
        : [];
    const choices = property.options.filter((o) =>
      o.name.toLowerCase().includes(query.toLowerCase()),
    );
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Edit ${property.name}`}
            disabled={saving}
            className="flex min-h-9 w-full flex-wrap items-center gap-1 rounded-md px-1 text-left focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            {selected.length ? (
              property.options
                .filter((o) => selected.includes(o.id))
                .map((o) => (
                  <PropertyTag key={o.id} name={o.name} color={o.color} />
                ))
            ) : (
              <span className="text-xs text-themed-dim">+ {property.name}</span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 space-y-2">
          <Input
            aria-label={`Search or create ${property.name}`}
            placeholder="Search or create a tag…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="max-h-56 overflow-y-auto">
            {choices.map((option) => (
              <label
                key={option.id}
                className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md p-1 hover:bg-[var(--surface-hover)]"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(option.id)}
                  disabled={saving}
                  onChange={async (e) => {
                    await onSave(
                      property.type === "select"
                        ? e.target.checked
                          ? option.id
                          : null
                        : e.target.checked
                          ? [...selected, option.id]
                          : selected.filter((id) => id !== option.id),
                    );
                  }}
                />
                <PropertyTag name={option.name} color={option.color} />
              </label>
            ))}
          </div>
          {query.trim() &&
            !property.options.some(
              (o) => o.name.toLowerCase() === query.trim().toLowerCase(),
            ) && (
              <Button
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={async () => {
                  await onCreateOption(query.trim());
                  setQuery("");
                }}
              >
                Create “{query.trim()}”
              </Button>
            )}
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void onSave(property.type === "tags" ? [] : null)}
          >
            Clear
          </Button>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Edit ${property.name}`}
          className="min-h-9 w-full truncate rounded-md px-1 text-left text-sm focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          {value === null || value === "" ? (
            <span className="text-themed-dim">—</span>
          ) : (
            String(value)
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 space-y-2">
        <Input
          aria-label={property.name}
          value={draft}
          type={
            property.type === "number"
              ? "number"
              : property.type === "date"
                ? "date"
                : "text"
          }
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          size="sm"
          disabled={saving}
          onClick={async () => {
            if (
              await onSave(
                draft === ""
                  ? null
                  : property.type === "number"
                    ? Number(draft)
                    : draft,
              )
            )
              setOpen(false);
          }}
        >
          Save
        </Button>
      </PopoverContent>
    </Popover>
  );
}
