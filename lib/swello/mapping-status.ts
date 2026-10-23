import { z } from "zod";

// Browser-safe local projection. This is Ripple's schema, not a guessed Swello API.
export const swelloMappingStatusSchema = z.object({
  available: z.boolean(),
  reason: z.enum(["disabled", "missing_configuration", "campaign_unavailable", "database_unavailable"]).nullable(),
  creatorUserId: z.string().nullable(),
  mapping: z.object({
    remoteCreatorId: z.number().int().positive(),
    revoked: z.boolean(),
    lastSyncedAt: z.string().nullable(),
    accounts: z.array(z.object({
      id: z.string(), platform: z.string(), username: z.string().nullable(),
      state: z.enum(["ready", "waiting", "disconnected"]), reason: z.string().nullable(),
      // Instagram only: whether Swello lets this account post trial reels (null = not reported yet).
      trialReelEligible: z.boolean().nullable().optional(),
    })),
  }).nullable(),
});
export type SwelloMappingStatus = z.infer<typeof swelloMappingStatusSchema>;
