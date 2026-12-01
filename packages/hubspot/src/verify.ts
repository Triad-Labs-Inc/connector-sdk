import { HUBSPOT_API_VERSION, HUBSPOT_READ_SCOPES, type CrmObject } from "./constants.js";
import type { ClientContext } from "./context.js";
import { classifyFailure, type FailureKind } from "./errors.js";
import type { CallOptions, HubSpotVerifyResult } from "./types.js";

const SCOPE_CHECKS: ReadonlyArray<{ object: CrmObject; scope: (typeof HUBSPOT_READ_SCOPES)[number] }> = [
  { object: "deals", scope: "crm.objects.deals.read" },
  { object: "companies", scope: "crm.objects.companies.read" },
  { object: "contacts", scope: "crm.objects.contacts.read" },
];

export function createVerify(context: ClientContext) {
  return async function verify(options: CallOptions = {}): Promise<HubSpotVerifyResult> {
    const { signal } = options;
    signal?.throwIfAborted();
    // One cheap list read per object type proves the key works and holds each scope.
    const outcomes = await Promise.allSettled(
      SCOPE_CHECKS.map(({ object }) =>
        context.transport.request<unknown>({
          operation: `HubSpot ${object} list read`,
          method: "GET",
          path: `/crm/objects/${HUBSPOT_API_VERSION}/${object}`,
          query: { limit: 1, archived: false },
          signal,
        }),
      ),
    );

    const failures: Array<{ scope: string; failure: FailureKind }> = [];
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status === "fulfilled") continue;
      const failure = classifyFailure(outcome.reason);
      if (!failure) throw outcome.reason; // caller abort or unexpected error
      failures.push({ scope: SCOPE_CHECKS[index]!.scope, failure });
    }

    if (failures.some(({ failure }) => failure.kind === "unauthorized")) return { status: "invalidKey" };
    const missing = failures.filter(({ failure }) => failure.kind === "forbidden").map(({ scope }) => scope);
    if (missing.length > 0) return { status: "missingScopes", scopes: missing };
    if (failures.length > 0) {
      const delays = failures.flatMap(({ failure }) =>
        failure.kind === "unavailable" && failure.retryAfterMs !== undefined ? [failure.retryAfterMs] : []);
      return delays.length > 0 ? { status: "unavailable", retryAfterMs: Math.max(...delays) } : { status: "unavailable" };
    }

    // Best effort: HubSpot documents this endpoint with the `oauth` scope, so a
    // Service Key may be refused. Any failure just leaves hubId undefined.
    const account = await context.account.get(signal);
    return account ? { status: "ok", hubId: account.hubId } : { status: "ok" };
  };
}
