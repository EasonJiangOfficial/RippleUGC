import { z } from "zod";
import { PHASE_ORDER } from "@/lib/planner/creative-phase";

export const PROPERTY_TYPES = [
  "tags",
  "select",
  "text",
  "number",
  "date",
  "checkbox",
] as const;
const id = z.string().uuid();
const label = z.string().trim().min(1).max(80);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
export const optionSchema = z.object({ id, name: label, color }).strict();
export const propertySchema = z
  .object({
    id,
    name: label,
    type: z.enum(PROPERTY_TYPES),
    options: z.array(optionSchema).max(100),
  })
  .strict();
export type PlannerProperty = z.infer<typeof propertySchema>;
export type PropertyValue = string | number | boolean | string[] | null;
export type RowValues = Record<string, PropertyValue>;
export const BUILTIN_PROPERTIES = [
  { id: "status", name: "Status", type: "select" },
  { id: "date", name: "Date", type: "date" },
  { id: "caption", name: "Caption", type: "text" },
  { id: "editorStatus", name: "Editor status", type: "select" },
] as const;
export const filterSchema = z
  .object({
    propertyId: z.string().min(1).max(64),
    operator: z.enum([
      "is",
      "isNot",
      "contains",
      "notContains",
      "empty",
      "notEmpty",
      "before",
      "after",
    ]),
    value: z
      .union([z.string().max(2000), z.number().finite(), z.boolean()])
      .default(""),
  })
  .strict();
export type PropertyFilter = z.infer<typeof filterSchema>;
export const viewSchema = z
  .object({
    visible: z.array(z.string().max(64)).max(54),
    groupBy: z.string().max(64).nullable(),
    groupOrder: z.enum(["custom", "asc", "desc"]),
    hideEmptyGroups: z.boolean(),
    sorts: z
      .array(
        z
          .object({
            propertyId: z.string().max(64),
            direction: z.enum(["asc", "desc"]),
          })
          .strict(),
      )
      .max(10),
    filters: z.array(filterSchema).max(20),
    filterMode: z.enum(["and", "or"]),
    rowOrder: z.array(z.string().min(1).max(128)).max(5000),
  })
  .strict();
export type PropertyView = z.infer<typeof viewSchema>;
export const plannerConfigSchema = z
  .object({
    properties: z.array(propertySchema).max(50),
    statusColors: z.record(z.string().max(64), color),
    table: viewSchema,
    board: viewSchema,
  })
  .strict()
  .superRefine((config, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    const unique = (values: string[]) => new Set(values).size === values.length;
    if (!unique(config.properties.map((p) => p.id)))
      fail("Duplicate property IDs");
    if (!unique(config.properties.map((p) => p.name.toLowerCase())))
      fail("Property names must be unique");
    for (const property of config.properties) {
      if (
        !unique(property.options.map((o) => o.id)) ||
        !unique(property.options.map((o) => o.name.toLowerCase()))
      )
        fail("Duplicate options");
      if (
        !["tags", "select"].includes(property.type) &&
        property.options.length
      )
        fail("Only select and tags have options");
    }
    const known = new Set<string>([
      ...BUILTIN_PROPERTIES.map((p) => p.id),
      ...config.properties.map((p) => p.id),
    ]);
    for (const view of [config.table, config.board]) {
      if (!unique(view.visible) || !unique(view.rowOrder))
        fail("Duplicate order entries");
      for (const key of [
        ...view.visible,
        ...view.sorts.map((s) => s.propertyId),
        ...view.filters.map((f) => f.propertyId),
        ...(view.groupBy ? [view.groupBy] : []),
      ]) {
        if (!known.has(key)) fail("Unknown property reference");
      }
    }
  });
export type PlannerConfig = z.infer<typeof plannerConfigSchema>;
export function defaultPlannerConfig(): PlannerConfig {
  const view: PropertyView = {
    visible: BUILTIN_PROPERTIES.map((p) => p.id),
    groupBy: null,
    groupOrder: "custom",
    hideEmptyGroups: false,
    sorts: [],
    filters: [],
    filterMode: "and",
    rowOrder: [],
  };
  return {
    properties: [],
    statusColors: {},
    table: structuredClone(view),
    board: { ...structuredClone(view), groupBy: "status" },
  };
}

export function validatePropertyValue(
  property: PlannerProperty,
  value: unknown,
): PropertyValue {
  if (value === null) return null;
  switch (property.type) {
    case "text":
      return z.string().max(2000).parse(value);
    case "number":
      return z.number().finite().parse(value);
    case "checkbox":
      return z.boolean().parse(value);
    case "date": {
      const date = z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .parse(value);
      if (
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw new Error("Invalid date");
      return date;
    }
    case "select": {
      const selected = z.string().uuid().parse(value);
      if (!property.options.some((o) => o.id === selected))
        throw new Error("Unknown option");
      return selected;
    }
    case "tags": {
      const selected = z.array(z.string().uuid()).max(100).parse(value);
      if (
        new Set(selected).size !== selected.length ||
        selected.some((v) => !property.options.some((o) => o.id === v))
      )
        throw new Error("Unknown or duplicate option");
      return selected;
    }
  }
}

/** Definitions are authoritative: deleted properties/options never reappear. */
export function prunePropertyValues(
  properties: PlannerProperty[],
  values: RowValues,
): RowValues {
  const result: RowValues = {};
  for (const property of properties) {
    let value = values[property.id];
    if (value === undefined) continue;
    if (property.type === "tags" && Array.isArray(value))
      value = value.filter((v) => property.options.some((o) => o.id === v));
    if (
      property.type === "select" &&
      !property.options.some((o) => o.id === value)
    )
      value = null;
    try {
      result[property.id] = validatePropertyValue(property, value);
    } catch {
      result[property.id] = null;
    }
  }
  return result;
}

export interface PropertyRow {
  id: string;
  status: string;
  scheduledAt: string;
  description: string;
  editorStatus?: string | null;
  sortOrder?: number | null;
}
export function propertyValue(
  row: PropertyRow,
  propertyId: string,
  values: RowValues,
): PropertyValue {
  switch (propertyId) {
    case "status":
      return row.status;
    case "date":
      return row.scheduledAt;
    case "caption":
      return row.description;
    case "editorStatus":
      return row.editorStatus ?? null;
    default:
      return values[propertyId] ?? null;
  }
}
const empty = (v: PropertyValue) =>
  v === null || v === "" || (Array.isArray(v) && v.length === 0);
export function matchesPropertyFilter(
  value: PropertyValue,
  filter: PropertyFilter,
): boolean {
  if (filter.propertyId === "date" && typeof value === "string")
    value = localPlannerDay(value);
  if (filter.operator === "empty") return empty(value);
  if (filter.operator === "notEmpty") return !empty(value);
  const equal = Array.isArray(value)
    ? value.includes(String(filter.value))
    : value === filter.value;
  const contains = Array.isArray(value)
    ? value.includes(String(filter.value))
    : String(value ?? "")
        .toLowerCase()
        .includes(String(filter.value).toLowerCase());
  switch (filter.operator) {
    case "is":
      return equal;
    case "isNot":
      return !equal;
    case "contains":
      return contains;
    case "notContains":
      return !contains;
    case "before":
      return !empty(value) && !Array.isArray(value) && value! < filter.value;
    case "after":
      return !empty(value) && !Array.isArray(value) && value! > filter.value;
  }
}
function compareValue(
  a: PropertyValue,
  b: PropertyValue,
  property?: PlannerProperty,
): number {
  if (empty(a) || empty(b)) return Number(empty(a)) - Number(empty(b));
  if (property && ["tags", "select"].includes(property.type)) {
    const ranks = (v: PropertyValue) =>
      (Array.isArray(v) ? v : [v])
        .map((id) => property.options.findIndex((o) => o.id === id))
        .sort((x, y) => x - y);
    const left = ranks(a),
      right = ranks(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++)
      if (left[i] !== right[i]) return left[i] - right[i];
    return left.length - right.length;
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean")
    return Number(a) - Number(b);
  return String(a).localeCompare(String(b), "en", {
    numeric: true,
    sensitivity: "base",
  });
}
export function organizePropertyRows<T extends PropertyRow>(
  rows: T[],
  config: PlannerConfig,
  view: PropertyView,
  values: Record<string, RowValues>,
): T[] {
  const order = new Map(view.rowOrder.map((id, i) => [id, i]));
  return rows
    .filter((row) => {
      const matches = view.filters.map((f) =>
        matchesPropertyFilter(
          propertyValue(row, f.propertyId, values[row.id] ?? {}),
          f,
        ),
      );
      return (
        !matches.length ||
        (view.filterMode === "and"
          ? matches.every(Boolean)
          : matches.some(Boolean))
      );
    })
    .sort((a, b) => {
      for (const sort of view.sorts) {
        const av = propertyValue(a, sort.propertyId, values[a.id] ?? {}),
          bv = propertyValue(b, sort.propertyId, values[b.id] ?? {});
        // Empty values stay last in either direction.
        if (empty(av) !== empty(bv))
          return Number(empty(av)) - Number(empty(bv));
        const result = compareValue(
          av,
          bv,
          config.properties.find((p) => p.id === sort.propertyId),
        );
        if (result) return result * (sort.direction === "asc" ? 1 : -1);
      }
      return (
        (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) ||
        (b.sortOrder ?? 0) - (a.sortOrder ?? 0) ||
        a.id.localeCompare(b.id)
      );
    });
}
export function groupPropertyRows<T extends PropertyRow>(
  rows: T[],
  config: PlannerConfig,
  view: PropertyView,
  values: Record<string, RowValues>,
): { key: string; name: string; rows: T[]; color?: string }[] {
  if (!view.groupBy) return [{ key: "all", name: "All posts", rows }];
  const property = config.properties.find((p) => p.id === view.groupBy);
  const groups = new Map<
    string,
    { key: string; name: string; rows: T[]; color?: string }
  >();
  if (view.groupBy === "status") {
    for (const phase of PHASE_ORDER)
      groups.set(phase, {
        key: phase,
        name: phase.replaceAll("_", " "),
        rows: [],
        color: config.statusColors[phase],
      });
  }
  for (const option of property?.options ?? [])
    groups.set(option.id, {
      key: option.id,
      name: option.name,
      color: option.color,
      rows: [],
    });
  if (property && ["tags", "select"].includes(property.type))
    groups.set("", { key: "", name: "No value", rows: [] });
  for (const row of rows) {
    let value = propertyValue(row, view.groupBy, values[row.id] ?? {});
    if (view.groupBy === "date" && typeof value === "string")
      value = localPlannerDay(value);
    const keys = empty(value)
      ? [""]
      : Array.isArray(value)
        ? value
        : [String(value)];
    for (const key of keys) {
      if (!groups.has(key))
        groups.set(key, { key, name: key || "No value", rows: [] });
      groups.get(key)!.rows.push(row);
    }
  }
  let result = [...groups.values()].filter(
    (g) => !view.hideEmptyGroups || g.rows.length,
  );
  if (view.groupOrder !== "custom")
    result = result.sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { numeric: true }) *
        (view.groupOrder === "asc" ? 1 : -1),
    );
  return result;
}

/** Built-in schedule grouping/filtering uses the viewer's local calendar day. */
function localPlannerDay(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function removeProperty(
  config: PlannerConfig,
  id: string,
): PlannerConfig {
  const clean = (view: PropertyView): PropertyView => ({
    ...view,
    visible: view.visible.filter((v) => v !== id),
    groupBy: view.groupBy === id ? null : view.groupBy,
    filters: view.filters.filter((f) => f.propertyId !== id),
    sorts: view.sorts.filter((s) => s.propertyId !== id),
  });
  return {
    ...config,
    properties: config.properties.filter((p) => p.id !== id),
    table: clean(config.table),
    board: clean(config.board),
  };
}
