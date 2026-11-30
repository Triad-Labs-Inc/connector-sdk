import { ConnectorProviderError } from "@triadlabs/connectors-core";
import type { HubSpotAuthProvider } from "./auth.js";
import { HUBSPOT_API_BASE_URL } from "./constants.js";
import { httpError, parseRetryAfter, retryAfterFromPolicy } from "./errors.js";

export interface RequestSpec {
  /** Human-readable operation name used in error messages, e.g. "HubSpot deal read". */
  operation: string;
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string | number | boolean | readonly string[] | undefined>;
  body?: unknown;
  signal?: AbortSignal;
}

export interface Transport {
  request<T>(spec: RequestSpec): Promise<T>;
  now(): number;
}

export interface TransportOptions {
  auth: HubSpotAuthProvider;
  fetch: typeof fetch;
  timeoutMs: number;
  now: () => number;
}

/**
 * One HTTP call to HubSpot: auth headers, per-request timeout combined with
 * the caller's signal, and typed errors. No retries; no response bodies or
 * credentials in error messages. A caller abort rejects with the caller's
 * abort reason, untouched.
 */
export function createTransport(options: TransportOptions): Transport {
  const { auth, timeoutMs, now } = options;
  const fetchImpl = options.fetch;

  async function request<T>(spec: RequestSpec): Promise<T> {
    const { operation, signal } = spec;
    signal?.throwIfAborted();
    const url = new URL(spec.path, HUBSPOT_API_BASE_URL);
    for (const [name, value] of Object.entries(spec.query ?? {})) {
      if (value === undefined) continue;
      url.searchParams.set(name, Array.isArray(value) ? value.join(",") : String(value));
    }
    const headers: Record<string, string> = { accept: "application/json", ...(await auth.headers(signal)) };
    let body: string | undefined;
    if (spec.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(spec.body);
    }

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const combined = combineSignals(signal, timeout.signal);
    const failure = (error: unknown): unknown => {
      if (signal?.aborted) return error;
      if (timeout.signal.aborted) return new ConnectorProviderError(`${operation} timed out`, undefined, true);
      if (error instanceof ConnectorProviderError) return error;
      return new ConnectorProviderError(`${operation} failed (network error)`, undefined, true);
    };
    try {
      let response: Response;
      try {
        response = await fetchImpl(url, { method: spec.method, headers, body, signal: combined.signal });
      } catch (error) {
        throw failure(error);
      }
      if (!response.ok) {
        let retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), now());
        if (response.status === 429 && retryAfterMs === undefined) {
          retryAfterMs = retryAfterFromPolicy(await readJsonQuietly(response));
        } else {
          await discardBody(response);
        }
        throw httpError(operation, response.status, retryAfterMs);
      }
      try {
        return (await response.json()) as T;
      } catch (error) {
        if (signal?.aborted || timeout.signal.aborted) throw failure(error);
        throw new ConnectorProviderError(`${operation} returned an unreadable response (HTTP ${response.status})`, response.status, true);
      }
    } finally {
      clearTimeout(timer);
      combined.dispose();
    }
  }

  return { request, now };
}

async function readJsonQuietly(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing useful to do; the body is never surfaced.
  }
}

function combineSignals(caller: AbortSignal | undefined, timeout: AbortSignal): { signal: AbortSignal; dispose(): void } {
  if (!caller) return { signal: timeout, dispose() {} };
  const controller = new AbortController();
  const fromCaller = () => controller.abort(caller.reason);
  const fromTimeout = () => controller.abort(timeout.reason);
  if (caller.aborted) fromCaller();
  caller.addEventListener("abort", fromCaller, { once: true });
  timeout.addEventListener("abort", fromTimeout, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      caller.removeEventListener("abort", fromCaller);
      timeout.removeEventListener("abort", fromTimeout);
    },
  };
}

/**
 * Lets one caller stop waiting on a shared in-flight promise without
 * cancelling it for the other callers.
 */
export function withSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}
