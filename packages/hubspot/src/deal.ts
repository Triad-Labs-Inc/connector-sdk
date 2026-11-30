import {
  associationLabels,
  batchReadRecords,
  isPrimaryCompany,
  listDealAssociations,
} from "./associations.js";
import {
  COMPANY_PROPERTIES,
  CONTACT_PROPERTIES,
  DEAL_DETAIL_PROPERTIES,
  DEAL_HEALTH_PROPERTIES,
  HUBSPOT_API_VERSION,
  MAX_DEAL_ASSOCIATIONS,
} from "./constants.js";
import { requireDealId, urlBuilderFor, type ClientContext } from "./context.js";
import { classifyFailure, HubSpotNotFoundError } from "./errors.js";
import { assignDefined, mapCompany, mapContact, mapDealSummary, prop, text, type CrmRecord } from "./mapping.js";
import type { CallOptions, HubSpotCompany, HubSpotContact, HubSpotDeal, HubSpotDealHealth } from "./types.js";

function readDeal(
  context: ClientContext,
  dealId: string,
  properties: readonly string[],
  signal: AbortSignal | undefined,
): Promise<CrmRecord> {
  return context.transport
    .request<CrmRecord>({
      operation: "HubSpot deal read",
      method: "GET",
      path: `/crm/objects/${HUBSPOT_API_VERSION}/deals/${dealId}`,
      query: { properties, archived: false },
      signal,
    })
    .then((record) => {
      if (!record || typeof record !== "object" || record.archived === true) {
        throw new HubSpotNotFoundError("HubSpot deal read failed (HTTP 404)");
      }
      return record;
    });
}

export function createGetDeal(context: ClientContext) {
  return async function getDeal(dealId: string, options: CallOptions = {}): Promise<HubSpotDeal> {
    const id = requireDealId(dealId);
    const { signal } = options;
    signal?.throwIfAborted();
    const [record, pipelines] = await Promise.all([
      readDeal(context, id, DEAL_DETAIL_PROPERTIES, signal),
      context.pipelines.get(signal),
    ]);

    const [contactLinks, companyLinks] = await Promise.all([
      listDealAssociations(context.transport, id, "contacts", MAX_DEAL_ASSOCIATIONS, signal),
      listDealAssociations(context.transport, id, "companies", MAX_DEAL_ASSOCIATIONS, signal),
    ]);
    const [contactRecords, companyRecords] = await Promise.all([
      contactLinks.associations.length > 0
        ? batchReadRecords(context.transport, "contacts", contactLinks.associations.map((a) => a.toObjectId), CONTACT_PROPERTIES, signal)
        : new Map<string, CrmRecord>(),
      companyLinks.associations.length > 0
        ? batchReadRecords(context.transport, "companies", companyLinks.associations.map((a) => a.toObjectId), COMPANY_PROPERTIES, signal)
        : new Map<string, CrmRecord>(),
    ]);

    const urls = await urlBuilderFor(context, [record, ...contactRecords.values(), ...companyRecords.values()], signal);
    const companies: HubSpotCompany[] = [];
    for (const association of companyLinks.associations) {
      const company = companyRecords.get(association.toObjectId);
      if (company) companies.push(mapCompany(company, isPrimaryCompany(association), urls));
    }
    const contacts: HubSpotContact[] = [];
    for (const association of contactLinks.associations) {
      const contact = contactRecords.get(association.toObjectId);
      if (contact) contacts.push(mapContact(contact, associationLabels(association), urls));
    }

    const summary = mapDealSummary(record, pipelines, urls);
    const primary = companies.find((company) => company.primary) ?? companies[0];
    const deal: HubSpotDeal = { ...summary, companies, contacts, contactsTruncated: contactLinks.truncated };
    return assignDefined(deal, { company: primary, description: prop(record, "description") });
  };
}

export function createCheckDeal(context: ClientContext) {
  return async function checkDeal(dealId: string, options: CallOptions = {}): Promise<HubSpotDealHealth> {
    const id = requireDealId(dealId);
    const { signal } = options;
    signal?.throwIfAborted();
    try {
      const record = await readDeal(context, id, DEAL_HEALTH_PROPERTIES, signal);
      const pipelines = await context.pipelines.get(signal);
      const pipelineId = prop(record, "pipeline") ?? "";
      const stageId = prop(record, "dealstage") ?? "";
      return {
        status: "ok",
        name: prop(record, "dealname") ?? "",
        stageId,
        isClosedWon: pipelines.stage(pipelineId, stageId)?.closedWon ?? false,
        modifiedAt: prop(record, "hs_lastmodifieddate") ?? text(record.updatedAt) ?? "",
      };
    } catch (error) {
      const failure = classifyFailure(error);
      if (!failure) throw error;
      switch (failure.kind) {
        case "notFound": return { status: "notFound" };
        case "unauthorized": return { status: "reconnectRequired" };
        case "forbidden": return { status: "forbidden" };
        default:
          return failure.retryAfterMs === undefined
            ? { status: "unavailable" }
            : { status: "unavailable", retryAfterMs: failure.retryAfterMs };
      }
    }
  };
}
