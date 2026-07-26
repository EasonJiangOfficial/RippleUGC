/**
 * Fixture `PayStructureValues` for the flat-rate pay lane visual harness.
 * Shape mirrors `PayStructureValues` in
 * `components/campaigns/PayStructureForm.tsx` on branch
 * `feat/pay-flat-rate-and-freeze-default`, SHA 8191dc96.
 */
import type { PayStructureValues } from "../harness-components/PayStructureFormSnapshot";

const base: PayStructureValues = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmMinViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: 14,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
};

/** Flat-rate lane OFF — the default, unremarkable state. */
export const FLAT_RATE_OFF: PayStructureValues = { ...base };

/** Flat-rate lane ON and editable, with a real amount set. */
export const FLAT_RATE_ON: PayStructureValues = {
  ...base,
  flatRateEnabled: true,
  flatRateAmount: 150,
};

/** Flat-rate lane ON but FROZEN — the JOIN wizard's replica case, where the
 *  lane is copied from the master and rendered disabled with a "Set by the
 *  campaign" note (`lockedLanes={["flatRate"]}` on the form). */
export const FLAT_RATE_LOCKED: PayStructureValues = {
  ...base,
  flatRateEnabled: true,
  flatRateAmount: 150,
};
