import { ConnectorAuthError, ConnectorProviderError } from "@triadlabs/connectors-core";

/** The requested HubSpot record does not exist, was archived, or is not visible to the key. */
export class HubSpotNotFoundError extends ConnectorProviderError {
  constructor(message = "HubSpot record not found (HTTP 404)") {
    super(message, 404, false);
    Object.defineProperty(this, "name", { value: "HubSpotNotFoundError", enumerable: false, configurable: true });
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 477 || status >= 500;
}

/** Same parsing as the Drive connector: delta-seconds or an HTTP date. */
export function parseRetryAfter(header: string | null | undefined, now: number): number | undefined {
  if (typeof header !== "string" || header.trim() === "") return undefined;
  const seconds = Number(header);
  const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isFinite(parsed) ? Math.max(0, parsed) : undefined;
}

/** Fallback delay for a 429 without Retry-After, from the documented `policyName`. */
export function retryAfterFromPolicy(body: unknown): number | undefined {
  const policy = typeof body === "object" && body !== null ? (body as { policyName?: unknown }).policyName : undefined;
  if (policy === "DAILY") return undefined;
  if (policy === "TEN_SECONDLY_ROLLING") return 10_000;
  return 1_000;
}

/** Builds the typed error for a non-2xx response. Never includes the body or credential. */
export function httpError(operation: string, status: number, retryAfterMs: number | undefined): Error {
  const message = `${operation} failed (HTTP ${status})`;
  if (status === 401) return new ConnectorAuthError(message);
  if (status === 404) return new HubSpotNotFoundError(message);
  return new ConnectorProviderError(message, status, isRetryableStatus(status), retryAfterMs);
}

export type FailureKind =
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "notFound" }
  | { kind: "unavailable"; retryAfterMs?: number };

/**
 * Classifies an error thrown by the transport for the non-throwing outcome
 * unions (`checkDeal`, `verify`). Returns undefined for errors that must
 * propagate untouched (caller aborts, programming errors).
 */
export function classifyFailure(error: unknown): FailureKind | undefined {
  if (error instanceof ConnectorAuthError) return { kind: "unauthorized" };
  if (error instanceof HubSpotNotFoundError) return { kind: "notFound" };
  if (error instanceof ConnectorProviderError) {
    if (error.status === 403) return { kind: "forbidden" };
    return error.retryAfterMs === undefined
      ? { kind: "unavailable" }
      : { kind: "unavailable", retryAfterMs: error.retryAfterMs };
  }
  return undefined;
}
