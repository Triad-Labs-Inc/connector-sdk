import { ConnectorScopeError } from "@triadlabs/connectors-core";
import { CONTACT_PROPERTIES } from "./constants.js";
import { optionalString, requireCompanyId, urlBuilderFor, type ClientContext } from "./context.js";
import { clampLimit, readCrmRecord, searchCrmPage } from "./crm.js";
import { mapContact } from "./mapping.js";
import type { HubSpotCompanyContactSearch, HubSpotCompanyContactSearchResult } from "./types.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Contacts associated with one company, through CRM search filtered on
 * `associations.company`. One search call per page, plus one company read
 * when the page is empty to tell "no contacts" from "no company" (a non-empty
 * page already proves the company exists).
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

    const page = await searchCrmPage(context, {
      object: "contacts",
      operation: "HubSpot company contact search",
      filters: [{ propertyName: "associations.company", operator: "EQ", value: id }],
      properties: CONTACT_PROPERTIES,
      // HubSpot's default order is oldest-created first; a picker reads better by name.
      sort: { propertyName: "lastname", direction: "ASCENDING" },
      limit: clampLimit(input.limit, DEFAULT_LIMIT, MAX_LIMIT),
      query: optionalString(input.query, "query"),
      after: optionalString(input.after, "after"),
      signal,
    });
    if (page.records.length === 0) {
      await readCrmRecord(context, { object: "companies", id, operation: "HubSpot company read", properties: [], signal });
    }

    const urls = await urlBuilderFor(context, page.records, signal);
    const result: HubSpotCompanyContactSearchResult = {
      contacts: page.records.map((record) => mapContact(record, [], urls)),
    };
    if (page.after) result.after = page.after;
    if (page.total !== undefined) result.total = page.total;
    return result;
  };
}
