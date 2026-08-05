"use client";

/**
 * Create/edit modal for a community Opportunities post. Collects the full field
 * set and hands the raw values back via `onSubmit` — the caller decides which
 * endpoint to hit (leader create/edit vs member referral submit) and how to
 * build the request body. The kind toggle shows on CREATE only (a post's kind
 * is fixed once created); the member referral form hides it entirely because
 * the server forces member submissions to REFERRAL/PENDING regardless.
 */
import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { NicheChipsInput } from "./NicheChipsInput";
import {
  EMPTY_FORM_VALUES,
  type OpportunityFormValues,
  type OpportunityKind,
} from "./opportunities-shared";

interface OpportunityFormModalProps {
  isOpen: boolean;
  mode: "create" | "edit";
  /** Prefill (edit mode, or a member form with defaults). */
  initial?: OpportunityFormValues | null;
  isSaving?: boolean;
  /** Defaults to true on create, false on edit. */
  showKindToggle?: boolean;
  title?: string;
  submitLabel?: string;
  onClose: () => void;
  onSubmit: (values: OpportunityFormValues) => void;
}

const KINDS: { value: OpportunityKind; label: string }[] = [
  { value: "OPPORTUNITY", label: "Opportunity" },
  { value: "REFERRAL", label: "Referral" },
];

// A deadline can only be in the future — block today and earlier in the picker.
function minDeadline(): string {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const textareaClass =
  "w-full rounded-lg border border-themed surface-card px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]";

export function OpportunityFormModal({
  isOpen,
  mode,
  initial,
  isSaving = false,
  showKindToggle,
  title,
  submitLabel,
  onClose,
  onSubmit,
}: OpportunityFormModalProps) {
  const [values, setValues] = useState<OpportunityFormValues>(EMPTY_FORM_VALUES);
  const [error, setError] = useState<string | null>(null);

  // Re-seed the form each time it opens (never mutate the incoming object).
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setValues(initial ? { ...initial, niches: [...initial.niches] } : EMPTY_FORM_VALUES);
  }, [isOpen, initial]);

  const kindVisible = showKindToggle ?? mode === "create";

  function handleSubmit() {
    if (!values.title.trim()) {
      setError("Title is required.");
      return;
    }
    setError(null);
    onSubmit(values);
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSaving ? () => {} : onClose}
      title={title ?? (mode === "edit" ? "Edit post" : "New opportunity")}
      size="2xl"
    >
      <div className="space-y-4">
        <Input
          label="Title"
          value={values.title}
          onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
          maxLength={200}
          placeholder="e.g. Brand X is hiring UGC creators"
          error={error ?? undefined}
        />

        <div>
          <label className="mb-1.5 block text-left text-sm font-medium text-themed">
            Description
          </label>
          <textarea
            value={values.description}
            onChange={(e) => setValues((v) => ({ ...v, description: e.target.value }))}
            maxLength={2000}
            rows={3}
            placeholder="What's the brief? What are you looking for?"
            className={textareaClass}
          />
        </div>

        <div>
          <label className="mb-1.5 block text-left text-sm font-medium text-themed">
            Niches
          </label>
          <NicheChipsInput
            value={values.niches}
            onChange={(niches) => setValues((v) => ({ ...v, niches }))}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Video type"
            value={values.videoType}
            onChange={(e) => setValues((v) => ({ ...v, videoType: e.target.value }))}
            maxLength={100}
            placeholder="e.g. Talking-head, B-roll"
          />
          <Input
            label="Pay range"
            value={values.payRange}
            onChange={(e) => setValues((v) => ({ ...v, payRange: e.target.value }))}
            maxLength={120}
            placeholder="e.g. $50–$150 / video"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-left text-sm font-medium text-themed">
            Bonuses
          </label>
          <textarea
            value={values.bonuses}
            onChange={(e) => setValues((v) => ({ ...v, bonuses: e.target.value }))}
            maxLength={500}
            rows={2}
            placeholder="e.g. 2% rev share, free product"
            className={textareaClass}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="opp-deadline"
              className="mb-1.5 block text-left text-sm font-medium text-themed"
            >
              Deadline
            </label>
            <input
              id="opp-deadline"
              type="date"
              value={values.deadline}
              min={minDeadline()}
              onChange={(e) => setValues((v) => ({ ...v, deadline: e.target.value }))}
              className={textareaClass}
            />
          </div>
          <div>
            <label
              htmlFor="opp-slots"
              className="mb-1.5 block text-left text-sm font-medium text-themed"
            >
              Slots
            </label>
            <input
              id="opp-slots"
              type="number"
              min={1}
              max={1000}
              value={values.slots}
              onChange={(e) => setValues((v) => ({ ...v, slots: e.target.value }))}
              placeholder="Unlimited"
              className={textareaClass}
            />
          </div>
        </div>

        <Input
          label="External link"
          type="url"
          value={values.externalLink}
          onChange={(e) => setValues((v) => ({ ...v, externalLink: e.target.value }))}
          maxLength={2048}
          placeholder="https://…"
        />

        {kindVisible && (
          <div>
            <label className="mb-1.5 block text-left text-sm font-medium text-themed">
              Type
            </label>
            <div className="flex gap-2">
              {KINDS.map((k) => {
                const active = values.kind === k.value;
                return (
                  <button
                    key={k.value}
                    type="button"
                    onClick={() => setValues((v) => ({ ...v, kind: k.value }))}
                    aria-pressed={active}
                    className={`rounded-full border px-4 py-1.5 text-sm transition ${
                      active
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                        : "border-themed text-themed-muted hover:border-themed"
                    }`}
                  >
                    {k.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-3 pt-1">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSubmit}
            isLoading={isSaving}
          >
            {submitLabel ?? (mode === "edit" ? "Save changes" : "Create")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
