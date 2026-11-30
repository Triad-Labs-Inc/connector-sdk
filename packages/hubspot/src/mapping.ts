import { OBJECT_TYPE_IDS, type CrmObject } from "./constants.js";
import type { PipelineIndex } from "./pipelines.js";
import type { HubSpotCompany, HubSpotContact, HubSpotDealSummary } from "./types.js";

/** Shape shared by HubSpot object reads, search results, and batch reads. Every field is treated as optional. */
export interface CrmRecord {
  id?: unknown;
  properties?: Record<string, unknown> | null;
  createdAt?: unknown;
  updatedAt?: unknown;
  archived?: unknown;
  url?: unknown;
}

export interface AccountDetails {
  hubId: string;
  uiDomain?: string;
}

/** Builds record URLs: the record's own `url` when usable, else one derived from learned account details. */
export type RecordUrlBuilder = (object: CrmObject, record: CrmRecord) => string | undefined;

export function createRecordUrlBuilder(account: AccountDetails | undefined): RecordUrlBuilder {
  return (object, record) => {
    const own = text(record.url);
    if (own && /^https:\/\//i.test(own) && !own.includes("{")) return own;
    const id = text(record.id);
    if (!account?.uiDomain || !id) return undefined;
    return `https://${account.uiDomain}/contacts/${account.hubId}/record/${OBJECT_TYPE_IDS[object]}/${id}`;
  };
}

/** Non-empty trimmed string or undefined. */
export function text(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function prop(record: CrmRecord, name: string): string | undefined {
  const properties = record.properties;
  return properties && typeof properties === "object" ? text(properties[name]) : undefined;
}

export function parseAmount(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function recordId(record: CrmRecord): string | undefined {
  return text(record.id);
}

export function mapDealSummary(record: CrmRecord, pipelines: PipelineIndex, url: RecordUrlBuilder): HubSpotDealSummary {
  const id = recordId(record) ?? "";
  const pipelineId = prop(record, "pipeline") ?? "";
  const stageId = prop(record, "dealstage") ?? "";
  const stage = pipelines.stage(pipelineId, stageId);
  const summary: HubSpotDealSummary = {
    id,
    name: prop(record, "dealname") ?? "",
    modifiedAt: prop(record, "hs_lastmodifieddate") ?? text(record.updatedAt) ?? "",
    pipelineId,
    pipelineLabel: pipelines.pipelineLabel(pipelineId) ?? pipelineId,
    stageId,
    stageLabel: stage?.label ?? stageId,
    isClosedWon: stage?.closedWon ?? false,
  };
  assignDefined(summary, {
    url: url("deals", record),
    amount: parseAmount(prop(record, "amount")),
    currency: prop(record, "deal_currency_code"),
    closeDate: prop(record, "closedate"),
  });
  return summary;
}

export function mapCompany(record: CrmRecord, primary: boolean, url: RecordUrlBuilder): HubSpotCompany {
  const company: HubSpotCompany = {
    id: recordId(record) ?? "",
    name: prop(record, "name") ?? "",
    primary,
  };
  assignDefined(company, { domain: prop(record, "domain"), url: url("companies", record) });
  return company;
}

export function mapContact(record: CrmRecord, associationLabels: string[], url: RecordUrlBuilder): HubSpotContact {
  const contact: HubSpotContact = { id: recordId(record) ?? "", associationLabels };
  assignDefined(contact, {
    firstName: prop(record, "firstname"),
    lastName: prop(record, "lastname"),
    email: prop(record, "email"),
    jobTitle: prop(record, "jobtitle"),
    phone: prop(record, "phone"),
    url: url("contacts", record),
  });
  return contact;
}

/** Copies only defined values so optional fields are absent rather than `undefined`. */
export function assignDefined<T extends object>(target: T, values: Partial<T>): T {
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
  return target;
}
