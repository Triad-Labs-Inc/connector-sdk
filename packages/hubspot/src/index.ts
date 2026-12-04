export {
  ConnectorAuthError,
  ConnectorProviderError,
  ConnectorScopeError,
  type ConnectorDocument,
} from "@triadlabs/connectors-core";
export { createHubSpotClient } from "./client.js";
export { HUBSPOT_API_VERSION, HUBSPOT_READ_SCOPES } from "./constants.js";
export { HubSpotNotFoundError } from "./errors.js";
export { renderDealDocument } from "./render.js";
export type {
  CallOptions,
  HubSpotClient,
  HubSpotClientOptions,
  HubSpotCompany,
  HubSpotCompanyContactSearch,
  HubSpotCompanyContactSearchResult,
  HubSpotContact,
  HubSpotCredentials,
  HubSpotDeal,
  HubSpotDealHealth,
  HubSpotDealSearch,
  HubSpotDealSearchResult,
  HubSpotDealSummary,
  HubSpotServiceKeyCredentials,
  HubSpotVerifyResult,
} from "./types.js";
