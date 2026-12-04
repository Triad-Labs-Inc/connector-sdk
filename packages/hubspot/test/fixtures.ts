/**
 * Fixtures shaped like the responses documented for HubSpot API version
 * 2026-09 (pipelines, object reads, search, associations, batch reads,
 * account details). Values are invented.
 */
import { createFakeHubSpot, type FakeHubSpot } from "./fake-hubspot.js";

export const PATHS = {
  pipelines: "/crm/pipelines/2026-09/deals",
  search: "/crm/objects/2026-09/deals/search",
  contactSearch: "/crm/objects/2026-09/contacts/search",
  company: (id: string) => `/crm/objects/2026-09/companies/${id}`,
  deal: (id: string) => `/crm/objects/2026-09/deals/${id}`,
  dealAssociations: (id: string, to: "contacts" | "companies") => `/crm/objects/2026-09/deals/${id}/associations/${to}`,
  dealCompanyBatch: "/crm/associations/2026-09/deals/companies/batch/read",
  batchRead: (object: "contacts" | "companies") => `/crm/objects/2026-09/${object}/batch/read`,
  list: (object: "deals" | "companies" | "contacts") => `/crm/objects/2026-09/${object}`,
  account: "/account-info/2026-09/details",
} as const;

const stage = (id: string, label: string, probability: string, displayOrder: number) => ({
  id,
  label,
  displayOrder,
  metadata: { isClosed: probability === "1.0" || probability === "0.0" ? "true" : "false", probability },
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
  archived: false,
  writePermissions: "CRM_PERMISSIONS_ENFORCEMENT",
});

/** Two pipelines whose closed-won stages have different IDs, one of them custom and mixed-case. */
export const PIPELINES = {
  results: [
    {
      id: "default",
      label: "Sales Pipeline",
      displayOrder: 0,
      archived: false,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      stages: [
        stage("appointmentscheduled", "Appointment Scheduled", "0.2", 0),
        stage("contractsent", "Contract Sent", "0.8", 1),
        stage("closedwon", "Closed Won", "1.0", 2),
        stage("closedlost", "Closed Lost", "0.0", 3),
      ],
    },
    {
      id: "88001",
      label: "Partner pipeline",
      displayOrder: 1,
      archived: false,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      stages: [
        stage("88002", "Qualified", "0.5", 0),
        stage("Partner_Won", "Partner Won", "1.0", 1),
        stage("88004", "Partner Lost", "0.0", 2),
      ],
    },
  ],
};

export const PIPELINES_WITHOUT_CLOSED_WON = {
  results: [
    {
      id: "default",
      label: "Sales Pipeline",
      stages: [stage("appointmentscheduled", "Appointment Scheduled", "0.2", 0), stage("closedlost", "Closed Lost", "0.0", 1)],
    },
  ],
};

export function dealRecord(id: string, properties: Record<string, string | null>, extra: Record<string, unknown> = {}) {
  return {
    id,
    properties: { hs_object_id: id, createdate: "2025-01-01T00:00:00Z", ...properties },
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2026-11-02T10:00:00Z",
    archived: false,
    ...extra,
  };
}

export const DEAL_1001 = dealRecord("1001", {
  dealname: "Acme renewal 2026",
  amount: "12500.50",
  deal_currency_code: "USD",
  closedate: "2026-10-15T00:00:00Z",
  pipeline: "default",
  dealstage: "closedwon",
  hs_lastmodifieddate: "2026-11-01T09:30:00Z",
  description: "Three-year renewal.\nIncludes onboarding.",
}, { url: "https://app.hubspot.com/contacts/123456/record/0-3/1001" });

export const DEAL_1002 = dealRecord("1002", {
  dealname: "Globex partner deal",
  amount: "",
  closedate: "2026-09-01T00:00:00Z",
  pipeline: "88001",
  dealstage: "Partner_Won",
  hs_lastmodifieddate: "2026-10-01T12:00:00Z",
}, { url: "https://app.hubspot.com/contacts/123456/record/0-3/1002" });

export const DEAL_1003 = dealRecord("1003", {
  dealname: "Initech pilot",
  amount: "not-a-number",
  pipeline: "default",
  dealstage: "closedwon",
  hs_lastmodifieddate: null,
}, { url: "https://app.hubspot.com/contacts/123456/record/0-3/1003" });

export function searchResponse(results: unknown[], extra: Record<string, unknown> = {}) {
  return { total: results.length, results, ...extra };
}

export function companyRecord(id: string, name: string, domain?: string) {
  return {
    id,
    properties: { name, ...(domain ? { domain } : {}), hs_object_id: id },
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-06-01T00:00:00Z",
    archived: false,
    url: `https://app.hubspot.com/contacts/123456/record/0-2/${id}`,
  };
}

export function contactRecord(id: string, properties: Record<string, string>) {
  return {
    id,
    properties: { hs_object_id: id, ...properties },
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-06-01T00:00:00Z",
    archived: false,
    url: `https://app.hubspot.com/contacts/123456/record/0-1/${id}`,
  };
}

/** Batch object read, echoing records for the requested IDs that exist in `known`. */
export function batchReadHandler(known: Map<string, unknown>) {
  return (call: { body: any }) => {
    const ids: string[] = call.body.inputs.map((input: { id: string }) => input.id);
    const results = ids.flatMap((id) => (known.has(id) ? [known.get(id)] : []));
    const missing = ids.filter((id) => !known.has(id));
    return {
      status: missing.length > 0 ? 207 : 200,
      body: {
        status: "COMPLETE",
        results,
        ...(missing.length > 0
          ? { numErrors: 1, errors: [{ status: "error", category: "OBJECT_NOT_FOUND", message: "Could not get some records", context: { ids: missing } }] }
          : {}),
        startedAt: "2026-11-30T00:00:00Z",
        completedAt: "2026-11-30T00:00:01Z",
      },
    };
  };
}

export function association(toObjectId: number, types: Array<{ category: string; typeId: number; label: string | null }>) {
  return { toObjectId, associationTypes: types };
}

export const UNLABELED_DEAL_CONTACT = { category: "HUBSPOT_DEFINED", typeId: 3, label: null };
export const UNLABELED_DEAL_COMPANY = { category: "HUBSPOT_DEFINED", typeId: 341, label: null };
export const PRIMARY_DEAL_COMPANY = { category: "HUBSPOT_DEFINED", typeId: 5, label: "Primary" };

export const ACCOUNT_DETAILS = {
  portalId: 123456,
  accountType: "STANDARD",
  timeZone: "US/Eastern",
  companyCurrency: "USD",
  additionalCurrencies: ["EUR"],
  utcOffset: "-05:00",
  utcOffsetMilliseconds: -18000000,
  uiDomain: "app.hubspot.com",
  dataHostingLocation: "na1",
};

/** A fake HubSpot with pipelines answered; tests add the routes they need. */
export function fakeWithPipelines(pipelines: unknown = PIPELINES): FakeHubSpot {
  return createFakeHubSpot().on("GET", PATHS.pipelines, { body: pipelines });
}
