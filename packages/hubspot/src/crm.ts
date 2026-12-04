import { HUBSPOT_API_VERSION, type CrmObject } from "./constants.js";
import type { ClientContext } from "./context.js";
import { HubSpotNotFoundError } from "./errors.js";
import { recordId, text, type CrmRecord } from "./mapping.js";

export interface SearchFilter {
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

export interface CrmSearchPage {
  records: CrmRecord[];
  after?: string;
  total?: number;
}

/** Clamps a search page size to 1..max, falling back to the default for non-numbers. */
export function clampLimit(limit: unknown, defaultLimit: number, maxLimit: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return defaultLimit;
  return Math.min(maxLimit, Math.max(1, Math.floor(limit)));
}

/** One CRM search page: posts the search and keeps records with an ID, the next cursor, and the total. */
export async function searchCrmPage(
  context: ClientContext,
  spec: {
    object: CrmObject;
    operation: string;
    filters: SearchFilter[];
    properties: readonly string[];
    sort: { propertyName: string; direction: "ASCENDING" | "DESCENDING" };
    limit: number;
    query?: string;
    after?: string;
    signal: AbortSignal | undefined;
  },
): Promise<CrmSearchPage> {
  const body: Record<string, unknown> = {
    filterGroups: spec.filters.length > 0 ? [{ filters: spec.filters }] : [],
    properties: [...spec.properties],
    sorts: [spec.sort],
    limit: spec.limit,
  };
  if (spec.query) body.query = spec.query;
  if (spec.after) body.after = spec.after;

  const response = await context.transport.request<SearchResponse>({
    operation: spec.operation,
    method: "POST",
    path: `/crm/objects/${HUBSPOT_API_VERSION}/${spec.object}/search`,
    body,
    signal: spec.signal,
  });
  const page: CrmSearchPage = {
    records: (Array.isArray(response?.results) ? response.results : []).filter((record) => recordId(record)),
  };
  const next = text(response?.paging?.next?.after);
  if (next) page.after = next;
  if (typeof response?.total === "number" && Number.isFinite(response.total)) page.total = response.total;
  return page;
}

/**
 * Reads one record. A missing body or an archived record throws
 * HubSpotNotFoundError, like an HTTP 404. An empty property list sends no
 * `properties` parameter (an existence check).
 */
export async function readCrmRecord(
  context: ClientContext,
  spec: { object: CrmObject; id: string; operation: string; properties: readonly string[]; signal: AbortSignal | undefined },
): Promise<CrmRecord> {
  const record = await context.transport.request<CrmRecord>({
    operation: spec.operation,
    method: "GET",
    path: `/crm/objects/${HUBSPOT_API_VERSION}/${spec.object}/${spec.id}`,
    query: { properties: spec.properties.length > 0 ? spec.properties : undefined, archived: false },
    signal: spec.signal,
  });
  if (!record || typeof record !== "object" || record.archived === true) {
    throw new HubSpotNotFoundError(`${spec.operation} failed (HTTP 404)`);
  }
  return record;
}
