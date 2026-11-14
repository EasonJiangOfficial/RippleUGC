export const PIPELINE_PHASES = ["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"] as const;
export type PipelinePhase = (typeof PIPELINE_PHASES)[number];
export type PipelineCounts = Record<PipelinePhase, number>;
export const PIPELINE_VIDEO_CAP = 300;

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
  videos: PipelineVideo[]; // filtered by ?campaignId when given, newest scheduledAt first
  videosTruncated: boolean;
}

export function emptyPipelineCounts(): PipelineCounts {
  return { NOT_STARTED: 0, FILMING: 0, EDITING: 0, FEEDBACK: 0, ERROR: 0, POSTED: 0 };
}
