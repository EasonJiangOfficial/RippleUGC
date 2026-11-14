export const PIPELINE_PHASES = ["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"] as const;
export type PipelinePhase = (typeof PIPELINE_PHASES)[number];
export type PipelineCounts = Record<PipelinePhase, number>;
/** Newest videos returned for EACH phase; a fuller phase lands in `truncatedPhases`. */
export const PIPELINE_VIDEOS_PER_PHASE = 50;
/** `?campaignId=none` narrows to campaignless ("No deal") videos. Never a cuid. */
export const PIPELINE_NO_DEAL_ID = "none";

export interface PipelineVideo {
  id: string; // ScheduledPost id (UI links to /posts/<id>)
  title: string;
  campaignId: string | null;
  campaignName: string; // "No deal" when campaignId is null
  phase: PipelinePhase;
  status: string; // PostStatus
  scheduledAt: string; // ISO
  thumbnailUrl: string | null;
}

export interface PipelineCampaignRow {
  campaignId: string | null;
  campaignName: string;
  counts: PipelineCounts;
  total: number;
}

export interface CreatorPipelineResponse {
  counts: PipelineCounts; // filtered by ?campaignId when given
  total: number;
  campaigns: PipelineCampaignRow[]; // always every deal in scope, total desc then name asc
  videos: PipelineVideo[]; // filtered by ?campaignId; per phase, up to PIPELINE_VIDEOS_PER_PHASE newest
  truncatedPhases: PipelinePhase[]; // phases holding more videos than `videos` lists
}

export function emptyPipelineCounts(): PipelineCounts {
  return { NOT_STARTED: 0, FILMING: 0, EDITING: 0, FEEDBACK: 0, ERROR: 0, POSTED: 0 };
}
