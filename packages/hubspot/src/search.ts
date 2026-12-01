import { ConnectorScopeError } from "@triadlabs/connectors-core";
import {
  batchReadDealCompanyAssociations,
  batchReadRecords,
  isPrimaryCompany,
  selectPrimaryCompany,
} from "./associations.js";
import { COMPANY_PROPERTIES, DEAL_SUMMARY_PROPERTIES, HUBSPOT_API_VERSION } from "./constants.js";
import { optionalString, urlBuilderFor, type ClientContext } from "./context.js";
import { mapCompany, mapDealSummary, recordId, text, type CrmRecord } from "./mapping.js";
import type { HubSpotDealSearch, HubSpotDealSearchResult } from "./types.js";

interface SearchFilter {
  propertyName: string;
  operator: "EQ" | "IN";
  value?: string;
  values?: string[];
}

interface SearchResponse {
  total?: unknown;
  results?: CrmRecord[] | null;
  paging?: { next?: { after?: unknown } | null } | null;
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 200;

export function clampLimit(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

export function createSearchDeals(context: ClientContext) {
  return async function searchDeals(input: HubSpotDealSearch = {}): Promise<HubSpotDealSearchResult> {
    if (typeof input !== "object" || input === null) throw new ConnectorScopeError("search input must be an object");
    const { signal } = input;
    signal?.throwIfAborted();
    const query = optionalString(input.query, "query");
    const pipelineId = optionalString(input.pipelineId, "pipelineId");
    const after = optionalString(input.after, "after");
    const stage = input.stage ?? "any";
    if (stage !== "any" && stage !== "closedWon") throw new ConnectorScopeError('stage must be "closedWon" or "any"');
    const includeCompany = Array.isArray(input.include) && input.include.includes("company");

    const pipelinesPromise = context.pipelines.get(signal);
    const filters: SearchFilter[] = [];
    if (stage === "closedWon") {
      const stageIds = (await pipelinesPromise).closedWonStageIds(pipelineId);
      if (stageIds.length === 0) return { deals: [], total: 0 };
      filters.push({ propertyName: "dealstage", operator: "IN", values: inValues(stageIds) });
    }
    if (pipelineId) filters.push({ propertyName: "pipeline", operator: "EQ", value: pipelineId });

    const body: Record<string, unknown> = {
      filterGroups: filters.length > 0 ? [{ filters }] : [],
      properties: [...DEAL_SUMMARY_PROPERTIES],
      // HubSpot's default order is oldest-created first, with or without free text;
      // a picker wants the most recently closed deals at the top.
      sorts: [{ propertyName: "closedate", direction: "DESCENDING" }],
      limit: clampLimit(input.limit),
    };
    if (query) body.query = query;
    if (after) body.after = after;

    const [response, pipelines] = await Promise.all([
      context.transport.request<SearchResponse>({
        operation: "HubSpot deal search",
        method: "POST",
        path: `/crm/objects/${HUBSPOT_API_VERSION}/deals/search`,
        body,
        signal,
      }),
      pipelinesPromise,
    ]);
    const records = (Array.isArray(response?.results) ? response.results : []).filter((record) => recordId(record));

    const companies = new Map<string, { record: CrmRecord; primary: boolean }>();
    if (includeCompany && records.length > 0) {
      const associations = await batchReadDealCompanyAssociations(context.transport, records.map((r) => recordId(r)!), signal);
      const chosen = new Map<string, { companyId: string; primary: boolean }>();
      for (const [dealId, list] of associations) {
        const association = selectPrimaryCompany(list);
        if (association) chosen.set(dealId, { companyId: association.toObjectId, primary: isPrimaryCompany(association) });
      }
      if (chosen.size > 0) {
        const companyRecords = await batchReadRecords(
          context.transport,
          "companies",
          [...chosen.values()].map((c) => c.companyId),
          COMPANY_PROPERTIES,
          signal,
        );
        for (const [dealId, { companyId, primary }] of chosen) {
          const record = companyRecords.get(companyId);
          if (record) companies.set(dealId, { record, primary });
        }
      }
    }

    const urls = await urlBuilderFor(context, [...records, ...[...companies.values()].map((c) => c.record)], signal);
    const deals = records.map((record) => {
      const summary = mapDealSummary(record, pipelines, urls);
      const company = companies.get(summary.id);
      if (company) summary.company = mapCompany(company.record, company.primary, urls);
      return summary;
    });

    const result: HubSpotDealSearchResult = { deals };
    const next = text(response?.paging?.next?.after);
    if (next) result.after = next;
    if (typeof response?.total === "number" && Number.isFinite(response.total)) result.total = response.total;
    return result;
  };
}

/**
 * HubSpot's search guide says string values used with IN must be lowercase,
 * while also saying enumeration filters (dealstage is one) are case-sensitive.
 * Sending the lowercase form plus the original (deduplicated) matches under
 * either reading; for the usual lowercase or numeric stage IDs it is one value.
 */
function inValues(stageIds: string[]): string[] {
  return [...new Set(stageIds.flatMap((id) => [id.toLowerCase(), id]))];
}
