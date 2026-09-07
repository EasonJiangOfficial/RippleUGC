"use client";

/**
 * Add Payment modal — records a manual (out-of-band) payment to a creator.
 *
 * Wired to POST /api/brand/payments: creates a PENDING Payment record. This
 * is bookkeeping only — no money moves here. The brand can then approve and
 * pay it through the normal Payments tab actions, or mark it sent when the
 * money already changed hands outside RippleUGC (Venmo, bank transfer, etc).
 *
 * The creator picker lists the brand's program members (GET
 * /api/brand/creators, backed by BrandMembership).
 */

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { DateField } from "@/components/ui/DateField";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/lib/toast-context";

interface CreatorOption {
  id: string;
  name: string | null;
  email: string;
}

interface CampaignOption {
  id: string;
  name: string;
  /**
   * True for the brand's own program campaign (userId === brandId). The
   * campaigns list is newest-first and includes creator-side copies, so the
   * default selection prefers the program campaign over campaigns[0].
   */
  isProgramCampaign?: boolean;
}

export interface AddPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaigns: CampaignOption[];
  /** Called after a successful create so the parent can refresh its list. */
  onCreated: () => void;
}

const PAYMENT_METHODS = [
  { value: "PAYPAL", label: "PayPal" },
  { value: "WISE", label: "Wise" },
  { value: "GUSTO", label: "Gusto" },
  { value: "WIRE", label: "Wire" },
] as const;

const MAX_NOTE_LENGTH = 500;

/**
 * V2.1 § Space, edge, depth — controls are 36px tall, 1px border, 16px
 * horizontal padding; § Components → Inputs — "Labels are micro-caps mono in
 * `muted`." `.glass-input` (app/globals.css) supplies the raised fill, the
 * load-bearing border and radius 0. Kept local rather than imported from the
 * payments page: this modal must not depend on a route component.
 */
const SELECT_CLASS = "glass-input h-9 w-full px-4 text-body-sm";
const FIELD_LABEL_CLASS =
  "mb-1.5 block font-mono text-micro uppercase text-themed-muted";

export function AddPaymentModal({
  isOpen,
  onClose,
  campaigns,
  onCreated,
}: AddPaymentModalProps) {
  const toast = useToast();

  const [creators, setCreators] = useState<CreatorOption[]>([]);
  const [creatorsLoading, setCreatorsLoading] = useState(false);

  const [creatorId, setCreatorId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<string>("PAYPAL");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchCreators = useCallback(async () => {
    setCreatorsLoading(true);
    try {
      const res = await fetch("/api/brand/creators");
      if (!res.ok) throw new Error("Failed to load creators");
      const data = await res.json();
      setCreators(
        Array.isArray(data.creators)
          ? data.creators.map((c: CreatorOption) => ({
              id: c.id,
              name: c.name ?? null,
              email: c.email,
            }))
          : [],
      );
    } catch {
      toast.error("Failed to load creators");
    } finally {
      setCreatorsLoading(false);
    }
  }, [toast]);

  // Load the creator roster when the modal opens; default the campaign to the
  // brand's program campaign (the list is newest-first and can lead with
  // creator-side copies), falling back to the first entry. The selector
  // stays fully editable either way.
  useEffect(() => {
    if (!isOpen) return;
    fetchCreators();
  }, [isOpen, fetchCreators]);

  useEffect(() => {
    if (isOpen && !campaignId && campaigns.length > 0) {
      const programCampaign = campaigns.find((c) => c.isProgramCampaign);
      setCampaignId((programCampaign ?? campaigns[0]).id);
    }
  }, [isOpen, campaignId, campaigns]);

  const resetForm = () => {
    setCreatorId("");
    setAmount("");
    setMethod("PAYPAL");
    setNote("");
    setDate("");
  };

  const handleSubmit = async () => {
    const parsedAmount = parseFloat(amount);
    if (!creatorId) {
      toast.error("Select a creator");
      return;
    }
    if (!campaignId) {
      toast.error("Select a UGC deal");
      return;
    }
    if (!amount || Number.isNaN(parsedAmount) || parsedAmount <= 0) {
      toast.error("Enter an amount greater than zero");
      return;
    }
    if (note.length > MAX_NOTE_LENGTH) {
      toast.error(`Note must be ${MAX_NOTE_LENGTH} characters or fewer`);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/brand/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId,
          campaignId,
          amount: parsedAmount,
          method,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(date ? { date } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const message =
          typeof data.error === "string"
            ? data.error
            : "Failed to add payment";
        toast.error(message);
        return;
      }
      toast.success("Payment added");
      resetForm();
      onClose();
      onCreated();
    } catch {
      toast.error("Failed to add payment");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add Payment">
      <div className="space-y-4">
        <p className="text-body-sm text-themed-dim">
          Record a payment outside of pay cycles, for example a bonus or a
          payout you already sent elsewhere. This only adds a record; it never
          sends money.
        </p>

        <div>
          <label className={FIELD_LABEL_CLASS}>
            Creator
          </label>
          <select
            value={creatorId}
            onChange={(e) => setCreatorId(e.target.value)}
            className={SELECT_CLASS}
            aria-label="Creator"
          >
            <option value="">
              {creatorsLoading ? "Loading creators..." : "Select creator..."}
            </option>
            {creators.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name ?? c.email}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-themed-muted mb-1.5">
            UGC Deal
          </label>
          <select
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
            aria-label="UGC Deal"
          >
            <option value="">Select UGC deal...</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={FIELD_LABEL_CLASS}>
              Amount ($)
            </label>
            <Input
              type="number"
              min={0}
              step={0.01}
              value={amount}
              placeholder="0.00"
              aria-label="Amount in dollars"
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div>
            <label className={FIELD_LABEL_CLASS}>
              Method
            </label>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className={SELECT_CLASS}
              aria-label="Payment method"
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className={FIELD_LABEL_CLASS}>
            Payment date (optional)
          </label>
          <DateField
            value={date}
            onChange={setDate}
            ariaLabel="Payment date"
            placeholder="Today"
          />
          <p className="mt-1 text-body-sm text-themed-dim">
            Use this to backdate a payment you already made. Leave empty for
            today.
          </p>
        </div>

        <div>
          <label className={FIELD_LABEL_CLASS}>
            Note (optional)
          </label>
          <Input
            type="text"
            value={note}
            maxLength={MAX_NOTE_LENGTH}
            placeholder="e.g. June bonus, paid via bank transfer"
            aria-label="Payment note"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        <Button
          className="w-full"
          onClick={handleSubmit}
          isLoading={isSubmitting}
          disabled={!creatorId || !campaignId || !amount}
        >
          Add Payment
        </Button>
      </div>
    </Modal>
  );
}
