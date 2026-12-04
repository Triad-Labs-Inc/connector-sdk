import { ConnectorAuthError } from "@triadlabs/connectors-core";
import { createAccountLookup } from "./account.js";
import { createAuthProvider } from "./auth.js";
import { createListCompanyContacts } from "./company-contacts.js";
import { DEFAULT_TIMEOUT_MS } from "./constants.js";
import type { ClientContext } from "./context.js";
import { createCheckDeal, createGetDeal } from "./deal.js";
import { createPipelineCache } from "./pipelines.js";
import { createSearchDeals } from "./search.js";
import { createTransport } from "./transport.js";
import type { HubSpotClient, HubSpotClientOptions } from "./types.js";
import { createVerify } from "./verify.js";

export function createHubSpotClient(options: HubSpotClientOptions): HubSpotClient {
  if (typeof options !== "object" || options === null) {
    throw new ConnectorAuthError("options.auth is required");
  }
  const auth = createAuthProvider(options.auth);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("No fetch implementation is available; pass options.fetch");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("options.timeoutMs must be a positive number");
  }
  const now = options.now ?? Date.now;

  const transport = createTransport({ auth, fetch: fetchImpl, timeoutMs, now });
  const context: ClientContext = {
    transport,
    pipelines: createPipelineCache(transport),
    account: createAccountLookup(transport),
  };
  return {
    verify: createVerify(context),
    searchDeals: createSearchDeals(context),
    getDeal: createGetDeal(context),
    checkDeal: createCheckDeal(context),
    listCompanyContacts: createListCompanyContacts(context),
  };
}
