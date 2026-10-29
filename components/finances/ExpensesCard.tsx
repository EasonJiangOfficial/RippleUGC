"use client";

/**
 * ExpensesCard — the creator's own costs on the Finances page (add, edit,
 * delete). The Profit tile on the page reads the same rows through
 * lib/finances/expenses.ts. Display only: never feeds payouts.
 */
import { useState } from "react";
import { Pencil, Plus, Receipt, Repeat, Trash2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { DateField, todayLocalISODate } from "@/components/ui/DateField";
import { Toggle } from "@/components/ui/Toggle";
import { SelectField } from "@/components/ui/SelectField";
import { DealOptionRow } from "@/components/posts/composer/DealOptionRow";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { useToast } from "@/lib/toast-context";
import { EXPENSE_CATEGORIES, expenseCategoryLabel } from "@/lib/finances/expenses";

export interface ExpenseItem {
  id: string;
  amountCents: number;
  currency: string;
  spentOn: string;
  category: string;
  note: string | null;
  campaignId: string | null;
  repeatsMonthly: boolean;
  endsOn: string | null;
}

interface Draft {
  amount: string;
  spentOn: string;
  category: string;
  campaignId: string;
  note: string;
  repeatsMonthly: boolean;
  endsOn: string;
}

function fmtCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** `YYYY-MM-DD` → "Oct 1, 2026", built from parts so no zone can shift it. */
function fmtDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function emptyDraft(campaignId: string): Draft {
  return { amount: "", spentOn: todayLocalISODate(), category: "EDITOR", campaignId, note: "", repeatsMonthly: false, endsOn: "" };
}

function toDraft(e: ExpenseItem): Draft {
  return {
    amount: (e.amountCents / 100).toFixed(2),
    spentOn: e.spentOn,
    category: e.category,
    campaignId: e.campaignId ?? "",
    note: e.note ?? "",
    repeatsMonthly: e.repeatsMonthly,
    endsOn: e.endsOn ?? "",
  };
}

export function ExpensesCard({
  expenses,
  campaigns,
  defaultCampaignId,
  onChanged,
}: {
  expenses: ExpenseItem[];
  campaigns: { id: string; name: string }[];
  /** The page's deal filter, preselected on a new expense. */
  defaultCampaignId: string;
  onChanged: () => void;
}) {
  const toast = useToast();
  // null = closed, "new" = adding, otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(defaultCampaignId));
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const dealName = (id: string | null) =>
    id ? campaigns.find((c) => c.id === id)?.name ?? "Deleted deal" : "General";

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const save = async () => {
    const cents = Math.round(Number(draft.amount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      toast.error("Enter an amount above $0.");
      return;
    }
    if (!draft.spentOn) {
      toast.error("Pick a date.");
      return;
    }
    const body = {
      amountCents: cents,
      spentOn: draft.spentOn,
      category: draft.category,
      campaignId: draft.campaignId || null,
      note: draft.note.trim() || null,
      repeatsMonthly: draft.repeatsMonthly,
      endsOn: draft.repeatsMonthly && draft.endsOn ? draft.endsOn : null,
    };
    setSaving(true);
    try {
      const res = await fetch(editing === "new" ? "/api/finances/expenses" : `/api/finances/expenses/${editing}`, {
        method: editing === "new" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not save the expense.");
      toast.success(editing === "new" ? "Expense added" : "Expense saved");
      setEditing(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("Delete this expense?")) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/finances/expenses/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete the expense.");
      toast.success("Expense deleted");
      if (editing === id) setEditing(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the expense.");
    } finally {
      setDeletingId(null);
    }
  };

  const form = (
    <div className="space-y-3 rounded-xl surface-secondary p-3" data-testid="expense-form">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input
          label="Amount (USD)"
          type="number"
          inputMode="decimal"
          min="0.01"
          step="0.01"
          placeholder="0.00"
          value={draft.amount}
          onChange={(e) => set("amount", e.target.value)}
        />
        <div className="min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-themed">
            {draft.repeatsMonthly ? "Starts" : "Date"}
          </span>
          <DateField value={draft.spentOn} onChange={(v) => set("spentOn", v)} ariaLabel="Expense date" className="w-full" />
        </div>
        {/* h-12 matches this form's Amount input and date fields. */}
        <div className="min-w-0">
          <label htmlFor="expense-category" className="mb-1.5 block text-sm font-medium text-themed">
            Category
          </label>
          <SelectField
            id="expense-category"
            value={draft.category}
            onValueChange={(v) => set("category", v)}
            className="h-12 px-4 text-sm"
            options={EXPENSE_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="expense-deal" className="mb-1.5 block text-sm font-medium text-themed">
            UGC deal
          </label>
          {/* "" is a real answer here: a general expense with no deal. */}
          <SelectField
            id="expense-deal"
            value={draft.campaignId}
            onValueChange={(v) => set("campaignId", v)}
            placeholder="Deleted deal"
            className="h-12 px-4 text-sm"
            options={[
              // The standard "no deal" row (hollow tile), named "General" as the
              // saved expense row below names it: one label per concept.
              { value: "", label: <DealOptionRow compact campaign={null} label="General" />, textValue: "General" },
              ...campaigns.map((c) => ({
                value: c.id,
                label: <DealOptionRow compact campaign={c} />,
                textValue: c.name,
              })),
            ]}
          />
        </div>
      </div>
      <Input
        label="Note (optional)"
        maxLength={500}
        placeholder="Editor for 10 Folk videos"
        value={draft.note}
        onChange={(e) => set("note", e.target.value)}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Toggle
            checked={draft.repeatsMonthly}
            onChange={(v) => set("repeatsMonthly", v)}
            label="Repeats monthly"
            size="sm"
            testId="expense-repeat"
          />
          {draft.repeatsMonthly && (
            <div className="min-w-0 sm:w-48">
              <span className="mb-1.5 block text-sm font-medium text-themed">Ends (optional)</span>
              <DateField
                value={draft.endsOn}
                onChange={(v) => set("endsOn", v)}
                min={draft.spentOn || undefined}
                placeholder="No end"
                ariaLabel="Last month of the expense"
                className="w-full"
              />
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setEditing(null)} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" onClick={save} isLoading={saving} disabled={saving}>
            {editing === "new" ? "Add expense" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <Card className="p-5" data-testid="expenses-card">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-themed">
            <MeaningIcon meaning="money" icon={Receipt} className="w-5 h-5" />
            Expenses
          </h2>
          <p className="mt-1 text-xs text-themed-dim">
            Your own costs, so you can see profit. Only you see these.
          </p>
        </div>
        {editing !== "new" && (
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            onClick={() => {
              setDraft(emptyDraft(defaultCampaignId));
              setEditing("new");
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" />
            Add expense
          </Button>
        )}
      </div>

      {editing === "new" && <div className="mb-3">{form}</div>}

      {expenses.length === 0 && editing !== "new" ? (
        <p className="rounded-xl surface-secondary p-3 text-sm text-themed-muted">
          No expenses yet. Add editor costs, tools, ads or gear to see your profit.
        </p>
      ) : (
        <ul className="space-y-3">
          {expenses.map((e) =>
            editing === e.id ? (
              <li key={e.id}>{form}</li>
            ) : (
              <li
                key={e.id}
                className="flex items-center justify-between gap-3 rounded-xl surface-secondary p-3"
                data-testid="expense-row"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-themed sm:truncate">
                    {expenseCategoryLabel(e.category)}
                    <span className="text-themed-muted"> · {dealName(e.campaignId)}</span>
                  </p>
                  <p className="mt-0.5 flex min-w-0 items-start gap-1 text-xs text-themed-muted sm:items-center">
                    {e.repeatsMonthly && <Repeat className="mt-0.5 h-3 w-3 shrink-0 sm:mt-0" aria-label="Monthly" />}
                    <span className="min-w-0 break-words sm:truncate">
                      {e.repeatsMonthly ? `Monthly from ${fmtDay(e.spentOn)}` : fmtDay(e.spentOn)}
                      {e.repeatsMonthly && e.endsOn ? ` to ${fmtDay(e.endsOn)}` : ""}
                      {e.note ? ` · ${e.note}` : ""}
                    </span>
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <p className="mr-1 text-sm font-bold tabular-nums text-themed">
                    {fmtCents(e.amountCents)}
                    {e.repeatsMonthly && <span className="text-xs font-normal text-themed-muted">/mo</span>}
                  </p>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Edit expense"
                    onClick={() => {
                      setDraft(toDraft(e));
                      setEditing(e.id);
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Delete expense"
                    onClick={() => remove(e.id)}
                    isLoading={deletingId === e.id}
                    disabled={deletingId === e.id}
                  >
                    {deletingId !== e.id && <Trash2 className="h-4 w-4" />}
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </Card>
  );
}
