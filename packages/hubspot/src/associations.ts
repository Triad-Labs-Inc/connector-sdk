import {
  BATCH_READ_MAX_INPUTS,
  DEAL_TO_PRIMARY_COMPANY_TYPE_ID,
  HUBSPOT_API_VERSION,
  type CrmObject,
} from "./constants.js";
import { recordId, text, type CrmRecord } from "./mapping.js";
import type { Transport } from "./transport.js";

export interface AssociationType {
  category?: string;
  typeId?: number;
  label?: string;
}

/** One associated record and every association type (label) linking it. */
export interface Association {
  toObjectId: string;
  types: AssociationType[];
}

interface RawAssociation {
  toObjectId?: unknown;
  associationTypes?: Array<{ category?: unknown; typeId?: unknown; label?: unknown }> | null;
}

interface AssociationPage {
  results?: RawAssociation[] | null;
  paging?: { next?: { after?: unknown } | null } | null;
}

interface BatchAssociationResponse {
  results?: Array<{ from?: { id?: unknown } | null; to?: RawAssociation[] | null }> | null;
}

interface BatchReadResponse {
  results?: CrmRecord[] | null;
}

/** Page size for single-record association reads. Paging covers the rest. */
const ASSOCIATION_PAGE_SIZE = 100;
/** Batch association reads accept up to 1,000 inputs. */
const BATCH_ASSOCIATION_MAX_INPUTS = 1_000;
/** Safety stop for a provider that keeps returning cursors. */
const MAX_ASSOCIATION_PAGES = 50;

function addAssociation(target: Map<string, Association>, raw: RawAssociation): void {
  const id = text(raw?.toObjectId);
  if (!id) return;
  const types: AssociationType[] = (Array.isArray(raw.associationTypes) ? raw.associationTypes : []).map((type) => {
    const value: AssociationType = {};
    const category = text(type?.category);
    if (category) value.category = category;
    const typeId = Number(type?.typeId);
    if (Number.isInteger(typeId)) value.typeId = typeId;
    const label = text(type?.label);
    if (label) value.label = label;
    return value;
  });
  const existing = target.get(id);
  if (existing) existing.types.push(...types);
  else target.set(id, { toObjectId: id, types });
}

/**
 * Reads one deal's associations to `toObject`, following paging, keeping
 * HubSpot's order, and stopping at `cap` records.
 */
export async function listDealAssociations(
  transport: Transport,
  dealId: string,
  toObject: CrmObject,
  cap: number,
  signal: AbortSignal | undefined,
): Promise<{ associations: Association[]; truncated: boolean }> {
  const collected = new Map<string, Association>();
  const seenCursors = new Set<string>();
  let after: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_ASSOCIATION_PAGES; page++) {
    const response = await transport.request<AssociationPage>({
      operation: `HubSpot deal ${toObject} association read`,
      method: "GET",
      path: `/crm/objects/${HUBSPOT_API_VERSION}/deals/${dealId}/associations/${toObject}`,
      query: { limit: ASSOCIATION_PAGE_SIZE, after },
      signal,
    });
    for (const raw of Array.isArray(response?.results) ? response.results : []) addAssociation(collected, raw);
    const next = text(response?.paging?.next?.after);
    if (collected.size >= cap) {
      truncated = collected.size > cap || next !== undefined;
      break;
    }
    if (!next || seenCursors.has(next)) break;
    seenCursors.add(next);
    after = next;
  }
  return { associations: [...collected.values()].slice(0, cap), truncated };
}

/** First page of company associations for many deals in one call per 1,000 deals. */
export async function batchReadDealCompanyAssociations(
  transport: Transport,
  dealIds: string[],
  signal: AbortSignal | undefined,
): Promise<Map<string, Association[]>> {
  const byDeal = new Map<string, Association[]>();
  for (const chunk of chunks(dealIds, BATCH_ASSOCIATION_MAX_INPUTS)) {
    // A 207 multi-status response lists deals without companies under `errors`;
    // that is normal and those deals simply get no company.
    const response = await transport.request<BatchAssociationResponse>({
      operation: "HubSpot deal company association batch read",
      method: "POST",
      path: `/crm/associations/${HUBSPOT_API_VERSION}/deals/companies/batch/read`,
      body: { inputs: chunk.map((id) => ({ id })) },
      signal,
    });
    for (const result of Array.isArray(response?.results) ? response.results : []) {
      const fromId = text(result?.from?.id);
      if (!fromId) continue;
      const associations = new Map<string, Association>();
      for (const existing of byDeal.get(fromId) ?? []) associations.set(existing.toObjectId, existing);
      for (const raw of Array.isArray(result.to) ? result.to : []) addAssociation(associations, raw);
      byDeal.set(fromId, [...associations.values()]);
    }
  }
  return byDeal;
}

/** Batch-reads records by ID, 100 per call. Records missing from the response are absent from the map. */
export async function batchReadRecords(
  transport: Transport,
  object: CrmObject,
  ids: string[],
  properties: readonly string[],
  signal: AbortSignal | undefined,
): Promise<Map<string, CrmRecord>> {
  const records = new Map<string, CrmRecord>();
  for (const chunk of chunks([...new Set(ids)], BATCH_READ_MAX_INPUTS)) {
    const response = await transport.request<BatchReadResponse>({
      operation: `HubSpot ${object} batch read`,
      method: "POST",
      path: `/crm/objects/${HUBSPOT_API_VERSION}/${object}/batch/read`,
      body: { inputs: chunk.map((id) => ({ id })), properties: [...properties], propertiesWithHistory: [] },
      signal,
    });
    for (const record of Array.isArray(response?.results) ? response.results : []) {
      const id = recordId(record);
      if (id && record.archived !== true) records.set(id, record);
    }
  }
  return records;
}

export function isPrimaryCompany(association: Association): boolean {
  return association.types.some(
    (type) => type.category === "HUBSPOT_DEFINED" && type.typeId === DEAL_TO_PRIMARY_COMPANY_TYPE_ID,
  );
}

/** The association flagged as primary company, otherwise the first one. */
export function selectPrimaryCompany(associations: Association[]): Association | undefined {
  return associations.find(isPrimaryCompany) ?? associations[0];
}

/** Distinct non-empty labels, in the order HubSpot returned them. */
export function associationLabels(association: Association): string[] {
  return [...new Set(association.types.map((type) => type.label).filter((label): label is string => !!label))];
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}
