/**
 * A fake HubSpot API: a fetch implementation that routes requests to handlers
 * and records every call. No test touches the network.
 */
export interface RecordedCall {
  method: string;
  url: URL;
  path: string;
  headers: Record<string, string>;
  body: any;
  signal?: AbortSignal;
}

export interface FakeResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = (call: RecordedCall) => FakeResponse | Promise<FakeResponse>;

// Deliberately not shaped like a real HubSpot key, so secret scanners ignore it.
export const SERVICE_KEY = "test-service-key-not-a-real-credential";

export function createFakeHubSpot() {
  const routes: Array<{ method: string; path: string | RegExp; handler: Handler }> = [];
  const calls: RecordedCall[] = [];

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const call: RecordedCall = {
      method,
      url,
      path: url.pathname,
      headers,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    init.signal?.throwIfAborted();
    const route = routes.find((r) => r.method === method && (typeof r.path === "string" ? r.path === url.pathname : r.path.test(url.pathname)));
    if (!route) throw new Error(`Unexpected request in test: ${method} ${url.pathname}`);
    const result = await route.handler(call);
    init.signal?.throwIfAborted();
    return new Response(result.body === undefined ? null : JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { "content-type": "application/json", ...result.headers },
    });
  }) as typeof globalThis.fetch;

  const api = {
    fetch,
    calls,
    on(method: string, path: string | RegExp, handler: Handler | FakeResponse) {
      routes.unshift({ method, path, handler: typeof handler === "function" ? handler : () => handler });
      return api;
    },
    callsTo(method: string, path: string | RegExp) {
      return calls.filter((c) => c.method === method && (typeof path === "string" ? c.path === path : path.test(c.path)));
    },
  };
  return api;
}

export type FakeHubSpot = ReturnType<typeof createFakeHubSpot>;

/** Resolves when `signal` aborts; used to build a never-answering endpoint. */
export function hangUntilAborted(call: RecordedCall): Promise<never> {
  return new Promise((_, reject) => {
    const signal = call.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
