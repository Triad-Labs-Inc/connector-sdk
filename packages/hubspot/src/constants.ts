/** Date-based HubSpot API version used in every request path. */
export const HUBSPOT_API_VERSION = "2026-09";

/** Scopes the customer's Service Key needs for every client method. */
export const HUBSPOT_READ_SCOPES = [
  "crm.objects.deals.read",
  "crm.objects.companies.read",
  "crm.objects.contacts.read",
] as const;

export const HUBSPOT_API_BASE_URL = "https://api.hubapi.com";

export const DEFAULT_TIMEOUT_MS = 30_000;
export const PIPELINE_CACHE_TTL_MS = 5 * 60_000;
/** Object batch-read endpoints accept at most 100 inputs. */
export const BATCH_READ_MAX_INPUTS = 100;
/** Hard cap on associations followed for a single deal. */
export const MAX_DEAL_ASSOCIATIONS = 500;
/** HUBSPOT_DEFINED association type for "Deal to primary company". */
export const DEAL_TO_PRIMARY_COMPANY_TYPE_ID = 5;

export const OBJECT_TYPE_IDS = {
  contacts: "0-1",
  companies: "0-2",
  deals: "0-3",
} as const;

export type CrmObject = keyof typeof OBJECT_TYPE_IDS;

export const DEAL_SUMMARY_PROPERTIES = [
  "dealname",
  "amount",
  "deal_currency_code",
  "closedate",
  "pipeline",
  "dealstage",
  "hs_lastmodifieddate",
] as const;
export const DEAL_DETAIL_PROPERTIES = [...DEAL_SUMMARY_PROPERTIES, "description"] as const;
export const DEAL_HEALTH_PROPERTIES = ["dealname", "pipeline", "dealstage", "hs_lastmodifieddate"] as const;
export const COMPANY_PROPERTIES = ["name", "domain"] as const;
export const CONTACT_PROPERTIES = ["firstname", "lastname", "email", "jobtitle", "phone"] as const;
