import { HUBSPOT_API_VERSION } from "./constants.js";
import { classifyFailure } from "./errors.js";
import { text, type AccountDetails } from "./mapping.js";
import { withSignal, type Transport } from "./transport.js";

export interface AccountLookup {
  /**
   * Resolves the account's Hub ID and UI domain, or undefined when HubSpot will
   * not tell us. Never rejects for provider failures; a caller abort still
   * rejects with the abort reason.
   */
  get(signal?: AbortSignal): Promise<AccountDetails | undefined>;
}

interface AccountDetailsResponse {
  portalId?: unknown;
  uiDomain?: unknown;
}

const HOSTNAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

/**
 * Memoized `GET /account-info/{version}/details`. HubSpot documents this
 * endpoint with the `oauth` scope, so a Service Key may be refused; that is
 * remembered as "unknown" and never surfaces as an error. Transient failures
 * (rate limits, 5xx, network) are not remembered, so a later call can retry.
 */
export function createAccountLookup(transport: Transport): AccountLookup {
  let settled: { value: AccountDetails | undefined } | undefined;
  let inFlight: Promise<AccountDetails | undefined> | undefined;

  return {
    get(signal) {
      signal?.throwIfAborted();
      if (settled) return Promise.resolve(settled.value);
      if (!inFlight) {
        const request = transport
          .request<AccountDetailsResponse>({
            operation: "HubSpot account details read",
            method: "GET",
            path: `/account-info/${HUBSPOT_API_VERSION}/details`,
          })
          .then(
            (response) => {
              const value = parseAccountDetails(response);
              settled = { value };
              return value;
            },
            (error: unknown) => {
              const failure = classifyFailure(error);
              if (failure && failure.kind !== "unavailable") settled = { value: undefined };
              return undefined;
            },
          )
          .finally(() => {
            if (inFlight === request) inFlight = undefined;
          });
        inFlight = request;
      }
      return withSignal(inFlight, signal);
    },
  };
}

function parseAccountDetails(response: AccountDetailsResponse | null | undefined): AccountDetails | undefined {
  const portalId = response?.portalId;
  const hubId = typeof portalId === "number" && Number.isSafeInteger(portalId) && portalId > 0
    ? String(portalId)
    : typeof portalId === "string" && /^\d+$/.test(portalId) ? portalId : undefined;
  if (!hubId) return undefined;
  const uiDomain = text(response?.uiDomain);
  return uiDomain && HOSTNAME.test(uiDomain) ? { hubId, uiDomain } : { hubId };
}
