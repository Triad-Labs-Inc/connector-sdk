/** A read-only HubSpot Service Key created by the customer's admin. */
export interface HubSpotServiceKeyCredentials {
  type: "service-key";
  key: string;
}

/**
 * Credentials accepted by the client. A discriminated union so OAuth can be
 * added later as a second member without changing call sites.
 */
export type HubSpotCredentials = HubSpotServiceKeyCredentials;

export interface HubSpotClientOptions {
  auth: HubSpotCredentials;
  /** Defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Per-request timeout, combined with the caller's signal. Default 30 000 ms. */
  timeoutMs?: number;
  /** Clock used by the pipeline cache and Retry-After dates. Default `Date.now`. */
  now?: () => number;
}

export interface CallOptions {
  signal?: AbortSignal;
}

export interface HubSpotClient {
  verify(options?: CallOptions): Promise<HubSpotVerifyResult>;
  searchDeals(input?: HubSpotDealSearch): Promise<HubSpotDealSearchResult>;
  getDeal(dealId: string, options?: CallOptions): Promise<HubSpotDeal>;
  checkDeal(dealId: string, options?: CallOptions): Promise<HubSpotDealHealth>;
}

export type HubSpotVerifyResult =
  | { status: "ok"; hubId?: string }
  | { status: "invalidKey" }
  | { status: "missingScopes"; scopes: string[] }
  | { status: "unavailable"; retryAfterMs?: number };

export interface HubSpotDealSearch {
  /** Free text; trimmed; empty means no text filter. */
  query?: string;
  /** Default `"any"`. */
  stage?: "closedWon" | "any";
  pipelineId?: string;
  /** `"company"` adds the primary company to each result. */
  include?: Array<"company">;
  /** Default 10, clamped to 1..200. */
  limit?: number;
  /** Opaque paging cursor from a previous result. */
  after?: string;
  signal?: AbortSignal;
}

export interface HubSpotDealSearchResult {
  deals: HubSpotDealSummary[];
  after?: string;
  total?: number;
}

export interface HubSpotDealSummary {
  id: string;
  name: string;
  url?: string;
  modifiedAt: string;
  amount?: number;
  currency?: string;
  closeDate?: string;
  pipelineId: string;
  pipelineLabel: string;
  stageId: string;
  stageLabel: string;
  isClosedWon: boolean;
  company?: HubSpotCompany;
}

export interface HubSpotDeal extends HubSpotDealSummary {
  description?: string;
  companies: HubSpotCompany[];
  contacts: HubSpotContact[];
  contactsTruncated: boolean;
}

export interface HubSpotCompany {
  id: string;
  name: string;
  domain?: string;
  url?: string;
  primary: boolean;
}

export interface HubSpotContact {
  id: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  jobTitle?: string;
  phone?: string;
  url?: string;
  associationLabels: string[];
}

export type HubSpotDealHealth =
  | { status: "ok"; name: string; stageId: string; isClosedWon: boolean; modifiedAt: string }
  | { status: "notFound" }
  | { status: "reconnectRequired" }
  | { status: "forbidden" }
  | { status: "unavailable"; retryAfterMs?: number };
