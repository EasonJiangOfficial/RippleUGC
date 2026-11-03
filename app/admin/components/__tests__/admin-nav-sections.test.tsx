// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminNav } from "../AdminNav";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";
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
  render(<AdminNav sections={visibleAdminSections(["costs", "invoices"], false)} activeTab="invoices" onSelect={() => {}} />);
  expect(screen.getByRole("tab", { name: "Money" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Invoices" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "Escrow" })).toBeNull();
});

it("omits the local strip when a section has one destination", () => {
  render(<AdminNav sections={visibleAdminSections(["stats", "manage"], false)} activeTab="stats" onSelect={() => {}} />);
  expect(screen.getByRole("tablist", { name: "Admin sections" })).toBeInTheDocument();
  expect(screen.queryByRole("tablist", { name: "Overview destinations" })).toBeNull();
});

it("selects a granted Platform destination from the compact mobile control", async () => {
  const onSelect = vi.fn();
  render(<AdminNav sections={visibleAdminSections(["settings", "inspiration-content"], false)} activeTab="settings" onSelect={onSelect} />);
  // Owner 2026-10-29: the native <select> became the app's SelectField, so options are read by opening it.
  const select = screen.getByRole("combobox", { name: "Platform destination" });
  expect(selectedText(select)).toBe("Settings");
  expect(openOptions(select).map((option) => option.textContent)).toEqual(["Settings", "Inspiration"]);
  closeOptions();
  await pickOption(select, "Inspiration");
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith("inspiration-content");
});
