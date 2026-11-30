import { HUBSPOT_API_VERSION, PIPELINE_CACHE_TTL_MS } from "./constants.js";
import { text } from "./mapping.js";
import { withSignal, type Transport } from "./transport.js";

export interface StageInfo {
  pipelineId: string;
  id: string;
  label: string;
  closedWon: boolean;
}

/** Deal pipelines and stages, indexed for label lookup and closed-won resolution. */
export interface PipelineIndex {
  pipelineLabel(pipelineId: string): string | undefined;
  stage(pipelineId: string, stageId: string): StageInfo | undefined;
  /** Stage IDs whose `metadata.probability` is exactly 1, optionally limited to one pipeline. */
  closedWonStageIds(pipelineId?: string): string[];
}

interface PipelinesResponse {
  results?: Array<{
    id?: unknown;
    label?: unknown;
    stages?: Array<{ id?: unknown; label?: unknown; metadata?: { probability?: unknown } | null }> | null;
  }> | null;
}

export function buildPipelineIndex(response: PipelinesResponse): PipelineIndex {
  const pipelineLabels = new Map<string, string>();
  const stages = new Map<string, StageInfo>(); // key: pipelineId \u0000 stageId
  const byStageId = new Map<string, StageInfo>(); // first occurrence, exact ID
  const byLowerStageId = new Map<string, StageInfo>();
  const ordered: StageInfo[] = [];

  for (const pipeline of Array.isArray(response?.results) ? response.results : []) {
    const pipelineId = text(pipeline?.id);
    if (!pipelineId) continue;
    pipelineLabels.set(pipelineId, text(pipeline.label) ?? pipelineId);
    for (const stage of Array.isArray(pipeline.stages) ? pipeline.stages : []) {
      const id = text(stage?.id);
      if (!id) continue;
      const info: StageInfo = {
        pipelineId,
        id,
        label: text(stage.label) ?? id,
        closedWon: isClosedWonProbability(stage.metadata?.probability),
      };
      stages.set(`${pipelineId}\u0000${id}`, info);
      if (!byStageId.has(id)) byStageId.set(id, info);
      if (!byLowerStageId.has(id.toLowerCase())) byLowerStageId.set(id.toLowerCase(), info);
      ordered.push(info);
    }
  }

  return {
    pipelineLabel: (pipelineId) => pipelineLabels.get(pipelineId),
    stage: (pipelineId, stageId) =>
      stages.get(`${pipelineId}\u0000${stageId}`) ?? byStageId.get(stageId) ?? byLowerStageId.get(stageId.toLowerCase()),
    closedWonStageIds: (pipelineId) => [
      ...new Set(ordered.filter((s) => s.closedWon && (pipelineId === undefined || s.pipelineId === pipelineId)).map((s) => s.id)),
    ],
  };
}

function isClosedWonProbability(value: unknown): boolean {
  const raw = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return raw === 1;
}

export interface PipelineCache {
  get(signal?: AbortSignal): Promise<PipelineIndex>;
}

/**
 * Per-client cache of deal pipelines. Fresh for five minutes by the injected
 * clock; concurrent callers share one in-flight request; failures are not
 * cached. The shared request is not tied to any one caller's signal.
 */
export function createPipelineCache(transport: Transport): PipelineCache {
  let cached: { index: PipelineIndex; fetchedAt: number } | undefined;
  let inFlight: Promise<PipelineIndex> | undefined;

  return {
    get(signal) {
      signal?.throwIfAborted();
      if (cached && transport.now() - cached.fetchedAt < PIPELINE_CACHE_TTL_MS) return Promise.resolve(cached.index);
      if (!inFlight) {
        const request = transport
          .request<PipelinesResponse>({
            operation: "HubSpot pipeline read",
            method: "GET",
            path: `/crm/pipelines/${HUBSPOT_API_VERSION}/deals`,
          })
          .then((response) => {
            const index = buildPipelineIndex(response);
            cached = { index, fetchedAt: transport.now() };
            return index;
          })
          .finally(() => {
            if (inFlight === request) inFlight = undefined;
          });
        request.catch(() => {}); // every waiter observes the failure through withSignal
        inFlight = request;
      }
      return withSignal(inFlight, signal);
    },
  };
}
