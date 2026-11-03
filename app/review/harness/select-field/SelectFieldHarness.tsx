"use client";

import * as React from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { Modal } from "@/components/ui/Modal";
import { SelectField, type SelectFieldProps } from "@/components/ui/SelectField";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";

const DEALS = [
  { value: "", label: "No UGC deal" },
  { value: "teamily", label: "Teamily" },
  { value: "krea", label: "Krea" },
  { value: "long", label: "A very long brand deal name that must truncate on a phone" },
];

const COUNTRIES: SelectFieldProps["options"] = [
  {
    group: "Bank transfer",
    options: [
      { value: "US", label: "United States" },
      { value: "GB", label: "United Kingdom" },
    ],
  },
  {
    group: "PayPal only",
    options: [
      { value: "BR", label: "Brazil" },
      { value: "XX", label: "Unsupported region", disabled: true, title: "Not supported yet" },
    ],
  },
];

const PLANS = [
  { value: "LITE", label: "Lite" },
  { value: "PRO", label: "Pro" },
  { value: "MAX", label: "Max" },
];

function Row({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
  return (
    <div data-testid={testId} className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-[var(--text-muted)]">{label}</span>
      {children}
    </div>
  );
}

function Controls({ prefix }: { prefix: string }) {
  const [deal, setDeal] = React.useState("");
  const [placeholderDeal, setPlaceholderDeal] = React.useState("");
  const [country, setCountry] = React.useState("");
  const [plan, setPlan] = React.useState("PRO");
  const [steps, setSteps] = React.useState<string[]>([]);
  const [reference, setReference] = React.useState("");

  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      <Row label="Reference: raw shadcn Select (PlannerSlideout)" testId={`${prefix}-reference`}>
        <Select value={reference || undefined} onValueChange={setReference}>
          <SelectTrigger aria-label="Reference deal">
            <SelectValue placeholder="Select a UGC deal" />
          </SelectTrigger>
          <SelectContent>
            {DEALS.slice(1).map((d) => (
              <SelectItem key={d.value} value={d.value}>
                {d.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label="Placeholder (no &quot;&quot; option)" testId={`${prefix}-placeholder`}>
        <SelectField
          aria-label="Placeholder deal"
          value={placeholderDeal}
          onValueChange={setPlaceholderDeal}
          placeholder="Select a UGC deal"
          options={DEALS.slice(1)}
        />
      </Row>
      <Row label="&quot;&quot; is a real option" testId={`${prefix}-empty`}>
        <SelectField aria-label="Deal" value={deal} onValueChange={setDeal} options={DEALS} />
      </Row>
      <Row label="Groups + a disabled option" testId={`${prefix}-groups`}>
        <SelectField
          aria-label="Country"
          value={country}
          onValueChange={setCountry}
          placeholder="Choose a country"
          options={COUNTRIES}
        />
      </Row>
      <Row label="Pill override" testId={`${prefix}-pill`}>
        <SelectField
          aria-label="Plan"
          value={plan}
          onValueChange={setPlan}
          options={PLANS}
          className="h-7 w-auto self-start gap-1 rounded-full border-[var(--color-primary)] px-2.5 text-xs font-medium text-[var(--color-primary)]"
        />
      </Row>
      <Row label={`Action picker (added: ${steps.join(", ") || "none"})`} testId={`${prefix}-action`}>
        <SelectField
          aria-label="Add step"
          value=""
          onValueChange={(v) => setSteps((s) => [...s, v])}
          placeholder="Add a step…"
          options={[
            { value: "Hook", label: "Film the hook" },
            { value: "Edit", label: "Edit" },
            { value: "Post", label: "Post" },
          ]}
        />
      </Row>
      <Row label="Disabled" testId={`${prefix}-disabled`}>
        <SelectField aria-label="Disabled" value="teamily" onValueChange={() => {}} options={DEALS} disabled />
      </Row>
      {/* VaShiftEditor's pattern: the label's space-y-1 must still put 4px above the trigger. */}
      <label data-testid={`${prefix}-spacey`} className="block space-y-1">
        <span className="block text-[12px] font-medium text-[var(--text-muted)]">space-y-1 parent (Timezone)</span>
        <SelectField aria-label="Timezone" value={deal} onValueChange={setDeal} options={DEALS} />
      </label>
    </div>
  );
}

// A select inside a clickable card whose menu opens over the card body: a
// mouse pick must not click through to the card (counter stays 0).
function ClickableCard() {
  const [opens, setOpens] = React.useState(0);
  const [phase, setPhase] = React.useState("FILMING");
  return (
    <div
      data-testid="card"
      role="button"
      tabIndex={0}
      onClick={() => setOpens((n) => n + 1)}
      onKeyDown={(e) => e.key === "Enter" && setOpens((n) => n + 1)}
      className="flex h-56 flex-col gap-3 rounded-lg border border-input p-4"
    >
      <span className="text-[12px] font-medium text-[var(--text-muted)]">
        Clickable card (stopPropagation). Card opened: <b data-testid="card-opens">{opens}</b>
      </span>
      <SelectField
        aria-label="Phase"
        value={phase}
        onValueChange={setPhase}
        stopPropagation
        className="w-48"
        options={[
          { value: "FILMING", label: "Filming" },
          { value: "EDITING", label: "Editing" },
          { value: "POSTED", label: "Posted" },
        ]}
      />
    </div>
  );
}

export function SelectFieldHarness({ open }: { open?: "slideout" | "modal" }) {
  const [slideout, setSlideout] = React.useState(open === "slideout");
  const [modal, setModal] = React.useState(open === "modal");

  return (
    <main className="min-h-screen bg-[var(--background)] px-4 py-8 text-[var(--text-body)] sm:px-10">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold text-foreground">SelectField</h1>
          <p className="text-[13px] text-[var(--text-muted)]">
            components/ui/SelectField.tsx in every mode, beside the planner&apos;s raw shadcn Select.
          </p>
        </header>
        <Controls prefix="page" />
        <ClickableCard />
        <div className="flex gap-3">
          <button
            type="button"
            className="h-9 rounded-md border border-input px-3 text-[13px]"
            onClick={() => setSlideout(true)}
          >
            Open slideout
          </button>
          <button
            type="button"
            className="h-9 rounded-md border border-input px-3 text-[13px]"
            onClick={() => setModal(true)}
          >
            Open modal
          </button>
        </div>
      </div>

      <SlideoutPanel open={slideout} onClose={() => setSlideout(false)} title="SelectField in a slideout">
        <div className="p-5">
          <Controls prefix="slideout" />
        </div>
      </SlideoutPanel>
      <Modal isOpen={modal} onClose={() => setModal(false)} title="SelectField in a modal">
        <Controls prefix="modal" />
      </Modal>
    </main>
  );
}
