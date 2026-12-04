import { describe, expect, it } from "vitest";
import {
  ConnectorAuthError,
  ConnectorProviderError,
  HUBSPOT_API_VERSION,
  HUBSPOT_READ_SCOPES,
  HubSpotNotFoundError,
  createHubSpotClient,
  type HubSpotCredentials,
} from "../src/index.js";
import { SERVICE_KEY, createFakeHubSpot, hangUntilAborted, type FakeHubSpot } from "./fake-hubspot.js";
import {
  ACCOUNT_DETAILS,
  DEAL_1001,
  PATHS,
  UNLABELED_DEAL_COMPANY,
  UNLABELED_DEAL_CONTACT,
  association,
  batchReadHandler,
  companyRecord,
  contactRecord,
  fakeWithPipelines,
  searchResponse,
} from "./fixtures.js";

function clientFor(fake: FakeHubSpot, extra: { timeoutMs?: number; now?: () => number } = {}) {
  return createHubSpotClient({ auth: { type: "service-key", key: SERVICE_KEY }, fetch: fake.fetch, ...extra });
}

function fullFake() {
  return fakeWithPipelines()
    .on("POST", PATHS.search, { body: searchResponse([DEAL_1001]) })
    .on("POST", PATHS.dealCompanyBatch, { body: { status: "COMPLETE", results: [{ from: { id: "1001" }, to: [association(9001, [UNLABELED_DEAL_COMPANY])] }] } })
    .on("GET", PATHS.deal("1001"), { body: DEAL_1001 })
    .on("GET", PATHS.dealAssociations("1001", "contacts"), { body: { results: [association(501, [UNLABELED_DEAL_CONTACT])] } })
    .on("GET", PATHS.dealAssociations("1001", "companies"), { body: { results: [association(9001, [UNLABELED_DEAL_COMPANY])] } })
    .on("POST", PATHS.batchRead("contacts"), batchReadHandler(new Map([["501", contactRecord("501", {})]])))
    .on("POST", PATHS.batchRead("companies"), batchReadHandler(new Map([["9001", companyRecord("9001", "Acme")]])))
    .on("GET", /^\/crm\/objects\/2026-09\/(deals|companies|contacts)$/, { body: { results: [] } })
    .on("GET", PATHS.account, { body: ACCOUNT_DETAILS });
}

describe("constants", () => {
  it("exports the API version and read scopes", () => {
    expect(HUBSPOT_API_VERSION).toBe("2026-09");
    expect(HUBSPOT_READ_SCOPES).toEqual(["crm.objects.deals.read", "crm.objects.companies.read", "crm.objects.contacts.read"]);
  });
});

describe("transport", () => {
  it("sends the key as a Bearer token to api.hubapi.com on date-based paths only", async () => {
    const fake = fullFake();
    const client = clientFor(fake);
    await client.verify();
    await client.searchDeals({ include: ["company"] });
    await client.getDeal("1001");
    await client.checkDeal("1001");

    expect(fake.calls.length).toBeGreaterThan(8);
    for (const call of fake.calls) {
      expect(call.url.origin).toBe("https://api.hubapi.com");
      expect(call.headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);
      expect(call.path).toMatch(/^\/(crm\/(objects|pipelines|associations)|account-info)\/2026-09(\/|$)/);
      expect(call.path).not.toMatch(/\/v\d+\//);
      if (call.method === "POST") expect(call.headers["content-type"]).toBe("application/json");
    }
    expect(new Set(fake.calls.map((c) => `${c.method} ${c.path}`))).toEqual(new Set([
      "GET /crm/objects/2026-09/deals",
      "GET /crm/objects/2026-09/companies",
      "GET /crm/objects/2026-09/contacts",
      "GET /account-info/2026-09/details",
      "GET /crm/pipelines/2026-09/deals",
      "POST /crm/objects/2026-09/deals/search",
      "POST /crm/associations/2026-09/deals/companies/batch/read",
      "POST /crm/objects/2026-09/companies/batch/read",
      "GET /crm/objects/2026-09/deals/1001",
      "GET /crm/objects/2026-09/deals/1001/associations/contacts",
      "GET /crm/objects/2026-09/deals/1001/associations/companies",
      "POST /crm/objects/2026-09/contacts/batch/read",
    ]));
  });

  it("trims surrounding whitespace from a pasted key", async () => {
    const fake = fullFake();
    const client = createHubSpotClient({ auth: { type: "service-key", key: `  ${SERVICE_KEY}\n` }, fetch: fake.fetch });
    await client.checkDeal("1001");
    expect(fake.calls[0]!.headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);
  });

  it("defaults to globalThis.fetch", async () => {
    const fake = fullFake();
    const original = globalThis.fetch;
    globalThis.fetch = fake.fetch;
    try {
      await createHubSpotClient({ auth: { type: "service-key", key: SERVICE_KEY } }).checkDeal("1001");
    } finally {
      globalThis.fetch = original;
    }
    expect(fake.calls).not.toHaveLength(0);
  });
});

describe("credential validation", () => {
  it.each([
    ["missing auth", undefined],
    ["empty key", { type: "service-key", key: "" }],
    ["blank key", { type: "service-key", key: "   " }],
    ["non-string key", { type: "service-key", key: 42 }],
    ["key with inner whitespace", { type: "service-key", key: "pat-na1 abc" }],
    ["key with a newline", { type: "service-key", key: "pat-na1\nabc" }],
    ["unknown type", { type: "oauth", accessToken: "x" }],
    ["missing type", { key: SERVICE_KEY }],
  ])("rejects %s with ConnectorAuthError", (_, auth) => {
    const fake = createFakeHubSpot();
    expect(() => createHubSpotClient({ auth: auth as HubSpotCredentials, fetch: fake.fetch })).toThrow(ConnectorAuthError);
    expect(fake.calls).toHaveLength(0);
  });

  it("never echoes the key in validation errors", () => {
    const secret = "pat-na1-secret value";
    try {
      createHubSpotClient({ auth: { type: "service-key", key: secret } });
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("secret");
    }
  });
});

describe("error mapping for searchDeals, getDeal, and listCompanyContacts", () => {
  async function errorFrom(response: { status: number; body?: unknown; headers?: Record<string, string> }, now?: () => number) {
    const fake = fakeWithPipelines()
      .on("POST", PATHS.search, response)
      .on("GET", PATHS.deal("1001"), response)
      .on("POST", PATHS.contactSearch, response);
    const client = clientFor(fake, { now });
    const searchError = await client.searchDeals().catch((e) => e);
    const getError = await client.getDeal("1001").catch((e) => e);
    const contactsError = await client.listCompanyContacts("9001").catch((e) => e);
    expect(getError.constructor).toBe(searchError.constructor);
    expect(contactsError.constructor).toBe(searchError.constructor);
    const fields = (e: any) => [e.status, e.retryable, e.retryAfterMs];
    expect(fields(contactsError)).toEqual(fields(searchError));
    return { searchError, getError, contactsError };
  }

  it("maps 401 to ConnectorAuthError", async () => {
    const { searchError, getError, contactsError } = await errorFrom({ status: 401, body: { status: "error", message: "Authentication credentials not found.", category: "INVALID_AUTHENTICATION" } });
    expect(searchError).toBeInstanceOf(ConnectorAuthError);
    expect(searchError.message).toBe("HubSpot deal search failed (HTTP 401)");
    expect(getError.message).toBe("HubSpot deal read failed (HTTP 401)");
    expect(contactsError.message).toBe("HubSpot company contact search failed (HTTP 401)");
  });

  it("maps 403 to a non-retryable ConnectorProviderError", async () => {
    const { searchError } = await errorFrom({ status: 403, body: { category: "MISSING_SCOPES", errors: [{ context: { requiredGranularScopes: ["crm.objects.deals.read"] } }] } });
    expect(searchError).toBeInstanceOf(ConnectorProviderError);
    expect(searchError).not.toBeInstanceOf(HubSpotNotFoundError);
    expect(searchError).toMatchObject({ status: 403, retryable: false, retryAfterMs: undefined });
  });

  it("maps 404 to HubSpotNotFoundError", async () => {
    const { searchError } = await errorFrom({ status: 404 });
    expect(searchError).toBeInstanceOf(HubSpotNotFoundError);
    expect(searchError).toBeInstanceOf(ConnectorProviderError);
    expect(searchError).toMatchObject({ status: 404, retryable: false });
  });

  it.each([
    ["TEN_SECONDLY_ROLLING", 10_000],
    ["DAILY", undefined],
    ["SECONDLY", 1_000],
    [undefined, 1_000],
  ])("maps 429 with policyName %s to retryAfterMs %s", async (policyName, expected) => {
    const body = { status: "error", message: "You have reached your limit.", errorType: "RATE_LIMIT", correlationId: "c", ...(policyName ? { policyName } : {}) };
    const { searchError } = await errorFrom({ status: 429, body });
    expect(searchError).toMatchObject({ status: 429, retryable: true, retryAfterMs: expected });
  });

  it("maps a 429 with an unreadable body to the default delay", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { status: 429, headers: { "content-type": "text/plain" } });
    const error = await clientFor(fake).searchDeals().catch((e) => e);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 1_000 });
  });

  it("prefers a Retry-After header, in seconds or as an HTTP date", async () => {
    const { searchError } = await errorFrom({ status: 429, headers: { "retry-after": "3" }, body: { policyName: "DAILY" } });
    expect(searchError.retryAfterMs).toBe(3_000);
    const now = Date.parse("2026-12-01T00:00:00Z");
    const dated = await errorFrom({ status: 477, headers: { "retry-after": "Tue, 01 Dec 2026 00:01:00 GMT" } }, () => now);
    expect(dated.searchError).toMatchObject({ status: 477, retryable: true, retryAfterMs: 60_000 });
  });

  it.each([
    [400, false],
    [408, true],
    [423, false],
    [500, true],
    [502, true],
    [503, true],
    [524, true],
  ])("maps HTTP %i to retryable %s", async (status, retryable) => {
    const { searchError } = await errorFrom({ status, body: { status: "error", message: "details" } });
    expect(searchError).toBeInstanceOf(ConnectorProviderError);
    expect(searchError).toMatchObject({ status, retryable, message: `HubSpot deal search failed (HTTP ${status})` });
  });

  it("maps network failures to a retryable ConnectorProviderError without a status", async () => {
    const client = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async () => { throw new TypeError(`fetch failed for Bearer ${SERVICE_KEY}`); }) as typeof fetch,
    });
    const error = await client.searchDeals().catch((e) => e);
    expect(error).toBeInstanceOf(ConnectorProviderError);
    expect(error).toMatchObject({ status: undefined, retryable: true, message: expect.stringMatching(/^HubSpot (deal search|pipeline read) failed \(network error\)$/) });
  });

  it("maps a malformed success body to a retryable ConnectorProviderError", async () => {
    const fake = fakeWithPipelines();
    const client = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async (input: string | URL | Request, init?: RequestInit) =>
        String(input).includes("/search") ? new Response("<html>", { status: 200 }) : fake.fetch(input, init)) as typeof fetch,
    });
    await expect(client.searchDeals()).rejects.toMatchObject({ status: 200, retryable: true });
  });

  it("times out a request that never answers", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, hangUntilAborted);
    const error = await clientFor(fake, { timeoutMs: 20 }).searchDeals().catch((e) => e);
    expect(error).toBeInstanceOf(ConnectorProviderError);
    expect(error).toMatchObject({ status: undefined, retryable: true, message: "HubSpot deal search timed out" });
  });

  it("passes a caller abort through untouched, before or during a request", async () => {
    const before = new AbortController();
    before.abort();
    const fake = fakeWithPipelines().on("POST", PATHS.search, hangUntilAborted);
    await expect(clientFor(fake).searchDeals({ signal: before.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(fake.calls).toHaveLength(0);

    const during = new AbortController();
    const reason = new DOMException("stop", "AbortError");
    const pending = clientFor(fake).searchDeals({ signal: during.signal });
    setTimeout(() => during.abort(reason), 5);
    await expect(pending).rejects.toBe(reason);
  });

  it("passes a caller abort through getDeal and verify", async () => {
    const controller = new AbortController();
    const fake = fakeWithPipelines()
      .on("GET", PATHS.deal("1001"), hangUntilAborted)
      .on("GET", /^\/crm\/objects\/2026-09\/(deals|companies|contacts)$/, hangUntilAborted);
    const client = clientFor(fake);
    const pendingDeal = client.getDeal("1001", { signal: controller.signal });
    const pendingVerify = client.verify({ signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await expect(pendingDeal).rejects.toMatchObject({ name: "AbortError" });
    await expect(pendingVerify).rejects.toMatchObject({ name: "AbortError" });
  });

  it("never puts the key in any thrown error message", async () => {
    const statuses = [400, 401, 403, 404, 408, 429, 477, 500, 503];
    const messages: string[] = [];
    for (const status of statuses) {
      // Hostile bodies that echo the key back must not leak into messages.
      const echo = { status: "error", message: `Bad token ${SERVICE_KEY}`, correlationId: SERVICE_KEY, policyName: SERVICE_KEY };
      const fake = createFakeHubSpot()
        .on("GET", PATHS.pipelines, { status, body: echo, headers: { "x-echo": SERVICE_KEY } })
        .on("POST", PATHS.search, { status, body: echo })
        .on("GET", PATHS.deal("1001"), { status, body: echo })
        .on("POST", PATHS.contactSearch, { status, body: echo });
      const client = clientFor(fake);
      for (const attempt of [client.searchDeals(), client.searchDeals({ stage: "closedWon" }), client.getDeal("1001"), client.listCompanyContacts("9001")]) {
        const error = await attempt.catch((e) => e);
        expect(error).toBeInstanceOf(Error);
        messages.push(error.message, String(error), JSON.stringify(error), error.stack ?? "");
      }
    }
    const netClient = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async () => { throw new Error(`socket hang up: ${SERVICE_KEY}`); }) as typeof fetch,
    });
    const netError = await netClient.getDeal("1001").catch((e) => e);
    messages.push(netError.message, String(netError), JSON.stringify(netError));
    for (const message of messages) {
      expect(message).not.toContain(SERVICE_KEY);
      expect(message).not.toContain("Bad token");
    }
  });
});

describe("verify", () => {
  function verifyFake(responses: Partial<Record<"deals" | "companies" | "contacts", { status?: number; body?: unknown; headers?: Record<string, string> }>>, account: { status?: number; body?: unknown } = { body: ACCOUNT_DETAILS }) {
    const fake = createFakeHubSpot().on("GET", PATHS.account, account);
    for (const object of ["deals", "companies", "contacts"] as const) {
      fake.on("GET", PATHS.list(object), responses[object] ?? { body: { results: [{ id: "1", properties: {} }], paging: { next: { after: "2" } } } });
    }
    return fake;
  }

  it("reads one record per object type and learns the hub ID", async () => {
    const fake = verifyFake({});
    await expect(clientFor(fake).verify()).resolves.toEqual({ status: "ok", hubId: "123456" });
    const lists = fake.calls.filter((c) => c.path !== PATHS.account);
    expect(lists.map((c) => c.path).sort()).toEqual([PATHS.list("companies"), PATHS.list("contacts"), PATHS.list("deals")]);
    for (const call of lists) expect(call.url.searchParams.get("limit")).toBe("1");
  });

  it("returns ok without a hub ID when the account lookup fails in any way", async () => {
    for (const account of [{ status: 403 }, { status: 401 }, { status: 500 }, { body: {} }, { body: { portalId: "abc" } }]) {
      await expect(clientFor(verifyFake({}, account)).verify()).resolves.toEqual({ status: "ok" });
    }
    const fake = verifyFake({});
    const client = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/account-info/")) throw new TypeError("network down");
        return fake.fetch(input, init);
      }) as typeof fetch,
    });
    await expect(client.verify()).resolves.toEqual({ status: "ok" });
  });

  it("returns invalidKey on any 401", async () => {
    const unauthorized = { status: 401, body: { status: "error", message: "Authentication credentials not found.", category: "INVALID_AUTHENTICATION" } };
    await expect(clientFor(verifyFake({ deals: unauthorized, companies: unauthorized, contacts: unauthorized })).verify()).resolves.toEqual({ status: "invalidKey" });
    await expect(clientFor(verifyFake({ contacts: unauthorized, deals: { status: 403 } })).verify()).resolves.toEqual({ status: "invalidKey" });
  });

  it("reports every missing scope, not just the first", async () => {
    const forbidden = { status: 403, body: { status: "error", category: "MISSING_SCOPES" } };
    await expect(clientFor(verifyFake({ deals: forbidden, contacts: forbidden })).verify()).resolves.toEqual({
      status: "missingScopes",
      scopes: ["crm.objects.deals.read", "crm.objects.contacts.read"],
    });
    await expect(clientFor(verifyFake({ companies: forbidden })).verify()).resolves.toEqual({
      status: "missingScopes",
      scopes: ["crm.objects.companies.read"],
    });
  });

  it("returns unavailable on rate limits, server errors, and network failures", async () => {
    await expect(clientFor(verifyFake({ deals: { status: 429, body: { policyName: "TEN_SECONDLY_ROLLING" } } })).verify())
      .resolves.toEqual({ status: "unavailable", retryAfterMs: 10_000 });
    await expect(clientFor(verifyFake({ companies: { status: 503 } })).verify()).resolves.toEqual({ status: "unavailable" });
    const client = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
    });
    await expect(client.verify()).resolves.toEqual({ status: "unavailable" });
  });

  it("does not look up the account unless the key works", async () => {
    const fake = verifyFake({ deals: { status: 401 } });
    await clientFor(fake).verify();
    expect(fake.callsTo("GET", PATHS.account)).toHaveLength(0);
  });
});
