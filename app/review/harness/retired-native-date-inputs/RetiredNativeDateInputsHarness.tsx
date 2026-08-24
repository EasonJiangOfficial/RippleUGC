"use client";

/**
 * The SHIPPED components, never copies.
 *
 * Three of the six call sites are modals that take plain props, so they are
 * rendered for real, one at a time (they portal an overlay, so opening two
 * would just stack them). The other three live inside a page or a table that
 * needs a seeded fetch to reach, so this harness reproduces their exact
 * `<DateField>` invocation — same size, same labels, same surrounding chrome —
 * and says so on screen rather than pretending it is the whole page.
 */
import { useState } from "react";

import { DateField } from "@/components/ui/DateField";
import { AddPaymentModal } from "@/components/brand/AddPaymentModal";
import { OpportunityFormModal } from "@/components/community/OpportunityFormModal";
import InvoiceFormModal from "@/app/admin/components/invoices/InvoiceFormModal";
import { EMPTY_FORM_VALUES } from "@/components/community/opportunities-shared";

const CAMPAIGNS = [
  { id: "camp-1", name: "Summer program", isProgramCampaign: true },
  { id: "camp-2", name: "Q3 launch" },
];

const BRANDS = [
  { id: "brand-1", email: "ops@example.com", brandName: "Northwind" },
];

type Panel = "none" | "payment" | "opportunity" | "invoice";

export function RetiredNativeDateInputsHarness() {
  const [panel, setPanel] = useState<Panel>("none");

  // app/brand/payments/page.tsx — the New Pay Cycle window.
  const [start, setStart] = useState("2026-07-01");
  const [end, setEnd] = useState("2026-07-31");
  // components/charts/CreatorCadenceSection.tsx — the single-day filter.
  const [day, setDay] = useState("2026-07-14");
  // components/org/CreatorTracker.tsx — the per-creator start date cell.
  const [joined, setJoined] = useState("2026-06-15");

  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <h1 className="text-base font-semibold text-themed">
            Retired native date inputs
          </h1>
          <p className="text-xs text-themed-muted">
            Every field below was an <code>&lt;input type=&quot;date&quot;&gt;</code>{" "}
            and is now the shared calendar picker.
          </p>
        </header>

        <section
          data-testid="panel-pay-cycle"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            Brand payments — New Pay Cycle
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-themed-muted">
                Start Date
              </label>
              <DateField
                value={start}
                onChange={setStart}
                ariaLabel="Start Date"
                placeholder="Pick a date"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-themed-muted">
                End Date
              </label>
              <DateField
                value={end}
                onChange={setEnd}
                ariaLabel="End Date"
                placeholder="Pick a date"
              />
            </div>
          </div>
        </section>

        <section
          data-testid="panel-cadence"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            Creator cadence — pick a day (UTC)
          </h2>
          <div className="flex items-center gap-2">
            <DateField
              ariaLabel="Pick a day (UTC)"
              value={day}
              onChange={setDay}
              size="sm"
              placeholder="Pick a date"
            />
          </div>
        </section>

        <section
          data-testid="panel-tracker"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            Creator tracker — start date cell
          </h2>
          <table className="w-full">
            <tbody>
              <tr>
                <td className="px-4 py-3 text-sm text-themed">Alice</td>
                <td className="px-4 py-3 text-sm">
                  <DateField
                    ariaLabel="Start date for Alice"
                    value={joined}
                    onChange={setJoined}
                    size="sm"
                    placeholder="Pick a date"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <section className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="open-payment"
            onClick={() => setPanel("payment")}
            className="rounded-lg border border-themed px-3 py-1.5 text-xs text-themed"
          >
            Open Add Payment
          </button>
          <button
            type="button"
            data-testid="open-opportunity"
            onClick={() => setPanel("opportunity")}
            className="rounded-lg border border-themed px-3 py-1.5 text-xs text-themed"
          >
            Open Opportunity form
          </button>
          <button
            type="button"
            data-testid="open-invoice"
            onClick={() => setPanel("invoice")}
            className="rounded-lg border border-themed px-3 py-1.5 text-xs text-themed"
          >
            Open Invoice form
          </button>
        </section>
      </div>

      <AddPaymentModal
        isOpen={panel === "payment"}
        onClose={() => setPanel("none")}
        campaigns={CAMPAIGNS}
        onCreated={() => setPanel("none")}
      />

      <OpportunityFormModal
        isOpen={panel === "opportunity"}
        mode="create"
        initial={EMPTY_FORM_VALUES}
        onClose={() => setPanel("none")}
        onSubmit={() => setPanel("none")}
      />

      {panel === "invoice" && (
        <InvoiceFormModal
          brands={BRANDS}
          initial={null}
          onClose={() => setPanel("none")}
          onSaved={() => setPanel("none")}
        />
      )}
    </div>
  );
}
