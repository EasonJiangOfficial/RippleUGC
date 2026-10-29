// @vitest-environment jsdom
/**
 * ExpensesCard deal picker: "" is a real answer (a general expense, no deal).
 * The picker is the standard dropdown (components/ui/SelectField, owner
 * 2026-10-29: "the ui need to match"), whose internal sentinel for "" must
 * never reach the wire: the POST carries campaignId null.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { ToastProvider } from "@/lib/toast-context";
import { ExpensesCard } from "@/components/finances/ExpensesCard";

vi.mock("@/components/ui/DateField", async () =>
  await import("@/__tests__/helpers/date-field-mock"),
);

let calls: Array<{ url: string; method: string; body: unknown }>;

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(init.body as string) : null,
      });
      return { ok: true, json: async () => ({}) } as unknown as Response;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExpensesCard deal picker", () => {
  it("sends campaignId null when 'No UGC deal' is picked, never the sentinel", async () => {
    const onChanged = vi.fn();
    render(
      <ToastProvider>
        <ExpensesCard
          expenses={[]}
          campaigns={[{ id: "camp-1", name: "Autumn drop" }]}
          defaultCampaignId="camp-1"
          onChanged={onChanged}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /add expense/i }));

    const deal = screen.getByLabelText("UGC deal");
    expect(within(deal).getByTestId("deal-option-camp-1")).toBeTruthy();
    await pickOption(deal, "No UGC deal");
    expect(selectedText(deal)).toBe("No UGC deal");
    expect(within(deal).getByTestId("deal-option-none")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Amount (USD)"), {
      target: { value: "40" },
    });
    const form = screen.getByTestId("expense-form");
    fireEvent.click(within(form).getByRole("button", { name: /add expense/i }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toBe("/api/finances/expenses");
    expect(post?.body).toMatchObject({ amountCents: 4000, campaignId: null });
    expect(JSON.stringify(post?.body)).not.toContain("__select_empty__");
  });
});
