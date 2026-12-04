import { ConnectorScopeError } from "@triadlabs/connectors-core";
import { CONTACT_PROPERTIES, HUBSPOT_API_VERSION } from "./constants.js";
import { optionalString, requireCompanyId, urlBuilderFor, type ClientContext } from "./context.js";
import { HubSpotNotFoundError } from "./errors.js";
import { mapContact, recordId, text, type CrmRecord } from "./mapping.js";
import type { HubSpotCompanyContactSearch, HubSpotCompanyContactSearchResult } from "./types.js";

interface SearchResponse {
  total?: unknown;
  results?: CrmRecord[] | null;
  paging?: { next?: { after?: unknown } | null } | null;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function clampContactLimit(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

/**
 * Throws HubSpotNotFoundError when the company does not exist, is archived, or
 * is not visible to the key. Only consulted when a search page comes back
 * empty: a non-empty page already proves the company exists.
 */
async function requireCompany(context: ClientContext, companyId: string, signal: AbortSignal | undefined): Promise<void> {
  const record = await context.transport.request<CrmRecord>({
    operation: "HubSpot company read",
    method: "GET",
    path: `/crm/objects/${HUBSPOT_API_VERSION}/companies/${companyId}`,
    query: { properties: ["name"], archived: false },
    signal,
  });
  if (!record || typeof record !== "object" || record.archived === true) {
    throw new HubSpotNotFoundError("HubSpot company read failed (HTTP 404)");
  }
}

/**
 * Contacts associated with one company, through CRM search filtered on
 * `associations.company`. One search call per page, plus one company read
 * when the page is empty to tell "no contacts" from "no company".
 */
export function createListCompanyContacts(context: ClientContext) {
  return async function listCompanyContacts(
    companyId: string,
    input: HubSpotCompanyContactSearch = {},
  ): Promise<HubSpotCompanyContactSearchResult> {
    const id = requireCompanyId(companyId);
    if (typeof input !== "object" || input === null) throw new ConnectorScopeError("contact search input must be an object");
    const { signal } = input;
    signal?.throwIfAborted();
    const query = optionalString(input.query, "query");
    const after = optionalString(input.after, "after");

    const body: Record<string, unknown> = {
      filterGroups: [{ filters: [{ propertyName: "associations.company", operator: "EQ", value: id }] }],
      properties: [...CONTACT_PROPERTIES],
      // HubSpot's default order is oldest-created first; a picker reads better by name.
      sorts: [{ propertyName: "lastname", direction: "ASCENDING" }],
      limit: clampContactLimit(input.limit),
    };
    if (query) body.query = query;
    if (after) body.after = after;

    const response = await context.transport.request<SearchResponse>({
      operation: "HubSpot company contact search",
      method: "POST",
      path: `/crm/objects/${HUBSPOT_API_VERSION}/contacts/search`,
      body,
      signal,
    });
    const records = (Array.isArray(response?.results) ? response.results : []).filter(
      (record) => recordId(record) && record.archived !== true,
    );
    if (records.length === 0) await requireCompany(context, id, signal);

    const urls = await urlBuilderFor(context, records, signal);
    const result: HubSpotCompanyContactSearchResult = {
      contacts: records.map((record) => mapContact(record, [], urls)),
    };
    const next = text(response?.paging?.next?.after);
    if (next) result.after = next;
    if (typeof response?.total === "number" && Number.isFinite(response.total)) result.total = response.total;
    return result;
  };
}
