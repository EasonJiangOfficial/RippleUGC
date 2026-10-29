"use client";

import { SelectField } from "@/components/ui/SelectField";

/**
 * The one sort dropdown for the creator lists: /inspiration popular creators
 * (PopularCreatorsSection) and the admin all-creators hub
 * (AllCreatorsSection). Both used to carry their own native <select> with
 * the same classes; owner 2026-10-29: "the ui need to match".
 */
export function CreatorSortSelect({
  value,
  onValueChange,
  sorts,
}: {
  value: string;
  onValueChange: (value: string) => void;
  sorts: ReadonlyArray<{ key: string; label: string; hint: string }>;
}) {
  return (
    <SelectField
      aria-label="Sort"
      value={value}
      onValueChange={onValueChange}
      title={sorts.find((s) => s.key === value)?.hint}
      className="w-auto min-w-[10rem]"
      options={sorts.map((s) => ({ value: s.key, label: s.label, title: s.hint }))}
    />
  );
}
