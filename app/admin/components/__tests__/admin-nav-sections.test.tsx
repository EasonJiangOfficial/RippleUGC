// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminNav } from "../AdminNav";
import { visibleAdminSections } from "@/lib/admin/admin-navigation";

afterEach(cleanup);

it("keeps keyboard focus and selection within the five primary sections", () => {
  const onSelect = vi.fn();
  render(<AdminNav sections={visibleAdminSections(["stats", "manage", "campaigns", "costs", "settings"], false)} activeTab="stats" onSelect={onSelect} />);
  const sections = screen.getByRole("tablist", { name: "Admin sections" });
  expect(Array.from(sections.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent)).toEqual(["Overview", "People", "Work", "Money", "Platform"]);
  const overview = within(sections).getByRole("tab", { name: "Overview" });
  overview.focus();
  fireEvent.keyDown(overview, { key: "End" });
  expect(onSelect).toHaveBeenCalledWith("settings");
  expect(within(sections).getByRole("tab", { name: "Platform" })).toHaveFocus();
});

it("shows only granted destinations inside the selected section", () => {
  render(<AdminNav sections={visibleAdminSections(["partner-calls", "boosted-accounts"], false)} activeTab="partner-calls" onSelect={() => {}} />);
  expect(screen.getByRole("tab", { name: "Work" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Partner calls" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "Edit jobs" })).toBeNull();
});

it("omits the local strip when a section has one destination", () => {
  render(<AdminNav sections={visibleAdminSections(["stats", "manage"], false)} activeTab="stats" onSelect={() => {}} />);
  expect(screen.getByRole("tablist", { name: "Admin sections" })).toBeInTheDocument();
  expect(screen.queryByRole("tablist", { name: "Overview destinations" })).toBeNull();
});

it("selects a granted Platform destination from the compact mobile control", () => {
  const onSelect = vi.fn();
  render(<AdminNav sections={visibleAdminSections(["settings", "inspiration-content"], false)} activeTab="settings" onSelect={onSelect} />);
  const select = screen.getByRole("combobox", { name: "Platform destination" });
  expect(Array.from((select as HTMLSelectElement).options).map((option) => option.value)).toEqual(["settings", "inspiration-content"]);
  fireEvent.change(select, { target: { value: "inspiration-content" } });
  expect(onSelect).toHaveBeenCalledWith("inspiration-content");
});
