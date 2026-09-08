import { describe, expect, it } from "vitest";
import { defaultPlannerConfig, groupPropertyRows, matchesPropertyFilter, organizePropertyRows, plannerConfigSchema, prunePropertyValues, removeProperty, validatePropertyValue, type PlannerProperty } from "../properties";

const property: PlannerProperty = { id: "10000000-0000-4000-8000-000000000001", name: "Tags", type: "tags", options: [
  { id: "10000000-0000-4000-8000-000000000002", name: "Priority", color: "#ff0000" },
  { id: "10000000-0000-4000-8000-000000000003", name: "Backlog", color: "#0000ff" },
] };
const [first, second] = property.options.map(o => o.id);
const rows = ["a", "b", "c"].map((id, i) => ({ id, status: "SCHEDULED", description: id, scheduledAt: `2026-09-${10 + i}`, sortOrder: i }));
describe("planner properties", () => {
  it("defaults to the four requested fields and status boards", () => {
    const c = defaultPlannerConfig();
    expect(c.table.visible).toEqual(["status", "date", "caption", "editorStatus"]);
    expect(c.board.groupBy).toBe("status");
    c.table.visible.pop();
    expect(c.board.visible).toHaveLength(4);
  });
  it("rejects invalid types, dates and unknown or duplicate tags", () => {
    expect(() => validatePropertyValue(property, [first, first])).toThrow();
    expect(() => validatePropertyValue(property, ["unknown"])).toThrow();
    expect(() => validatePropertyValue({ ...property, type: "number" }, "10")).toThrow();
    expect(() => validatePropertyValue({ ...property, type: "date" }, "2026-02-30")).toThrow();
    expect(validatePropertyValue({ ...property, type: "checkbox" }, false)).toBe(false);
  });
  it("prunes deleted tags and properties without touching unrelated values", () => {
    expect(prunePropertyValues([{ ...property, options: [property.options[1]] }], { [property.id]: [first, second], deleted: "old" })).toEqual({ [property.id]: [second] });
  });
  it("rejects dangling view references and duplicate names", () => {
    const c = defaultPlannerConfig();
    c.table.visible.push("missing");
    expect(plannerConfigSchema.safeParse(c).success).toBe(false);
    c.table.visible.pop(); c.properties = [property, { ...property, id: first }];
    expect(plannerConfigSchema.safeParse(c).success).toBe(false);
  });
  it("sorts tags by option order, not their labels, keeping empties last", () => {
    const c = defaultPlannerConfig(); c.properties = [property]; c.table.sorts = [{ propertyId: property.id, direction: "asc" }];
    const values = { a: { [property.id]: [second] }, b: { [property.id]: [first] } };
    expect(organizePropertyRows(rows, c, c.table, values).map(r => r.id)).toEqual(["b", "a", "c"]);
    c.table.sorts[0].direction = "desc";
    expect(organizePropertyRows(rows, c, c.table, values).map(r => r.id)).toEqual(["a", "b", "c"]);
  });
  it("supports stable custom row order", () => {
    const c = defaultPlannerConfig(); c.table.rowOrder = ["c", "a"];
    expect(organizePropertyRows(rows, c, c.table, {}).map(r => r.id)).toEqual(["c", "a", "b"]);
  });
  it("keeps false and zero nonempty and supports multi-tag membership", () => {
    expect(matchesPropertyFilter(false, { propertyId: "x", operator: "empty", value: "" })).toBe(false);
    expect(matchesPropertyFilter(0, { propertyId: "x", operator: "notEmpty", value: "" })).toBe(true);
    expect(matchesPropertyFilter([first, second], { propertyId: "x", operator: "contains", value: second })).toBe(true);
  });
  it("combines filters using AND or OR", () => {
    const c = defaultPlannerConfig(); c.table.filters = ["a", "b"].map(value => ({ propertyId: "caption", operator: "is", value }));
    expect(organizePropertyRows(rows, c, c.table, {})).toHaveLength(0);
    c.table.filterMode = "or";
    expect(organizePropertyRows(rows, c, c.table, {})).toHaveLength(2);
  });
  it("multi-tag boards show the same row in each tag plus an untagged group", () => {
    const c = defaultPlannerConfig(); c.properties = [property]; c.board.groupBy = property.id;
    const grouped = groupPropertyRows(rows, c, c.board, { a: { [property.id]: [first, second] } });
    expect(grouped.map(g => g.rows.map(r => r.id))).toEqual([["a"], ["a"], ["b", "c"]]);
    expect(grouped[0].rows[0]).toBe(rows[0]);
  });
  it("removing a property repairs both views", () => {
    const c = defaultPlannerConfig(); c.properties = [property]; c.board.groupBy = property.id; c.table.visible.push(property.id); c.board.filters = [{ propertyId: property.id, operator: "empty", value: "" }];
    const next = removeProperty(c, property.id);
    expect(next.properties).toEqual([]); expect(next.board.groupBy).toBeNull(); expect(next.board.filters).toEqual([]); expect(plannerConfigSchema.safeParse(next).success).toBe(true);
  });
});
