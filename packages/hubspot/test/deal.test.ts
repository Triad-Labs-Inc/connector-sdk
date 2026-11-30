import { describe, expect, it } from "vitest";
import { ConnectorScopeError, HubSpotNotFoundError, createHubSpotClient } from "../src/index.js";
import { SERVICE_KEY, type FakeHubSpot } from "./fake-hubspot.js";
import {
  ACCOUNT_DETAILS,
  DEAL_1001,
  DEAL_1002,
  PATHS,
  PRIMARY_DEAL_COMPANY,
  UNLABELED_DEAL_COMPANY,
  UNLABELED_DEAL_CONTACT,
  association,
  batchReadHandler,
  companyRecord,
  contactRecord,
  dealRecord,
  fakeWithPipelines,
} from "./fixtures.js";

function clientFor(fake: FakeHubSpot) {
  return createHubSpotClient({ auth: { type: "service-key", key: SERVICE_KEY }, fetch: fake.fetch });
}

function standardDealFake(deal: unknown = DEAL_1001) {
  const contacts = new Map<string, unknown>([
    ["501", contactRecord("501", { firstname: "Ada", lastname: "Lovelace", email: "ada@acme.example", jobtitle: "CTO", phone: "+1 555 0100" })],
    ["502", contactRecord("502", { email: "bob@acme.example" })],
  ]);
  const companies = new Map<string, unknown>([
    ["9001", companyRecord("9001", "Acme Corp", "acme.example")],
    ["9002", companyRecord("9002", "Acme Holdings")],
  ]);
  return fakeWithPipelines()
    .on("GET", PATHS.deal("1001"), { body: deal })
    .on("GET", PATHS.dealAssociations("1001", "contacts"), {
      body: {
        results: [
          association(502, [UNLABELED_DEAL_CONTACT, { category: "USER_DEFINED", typeId: 30, label: "Decision maker" }, { category: "USER_DEFINED", typeId: 31, label: "Decision maker" }, { category: "USER_DEFINED", typeId: 32, label: "" }]),
          association(501, [UNLABELED_DEAL_CONTACT, { category: "USER_DEFINED", typeId: 33, label: "Champion" }]),
          association(599, [UNLABELED_DEAL_CONTACT]), // associated but missing from the batch read
        ],
      },
    })
    .on("GET", PATHS.dealAssociations("1001", "companies"), {
      body: { results: [association(9002, [UNLABELED_DEAL_COMPANY]), association(9001, [UNLABELED_DEAL_COMPANY, PRIMARY_DEAL_COMPANY])] },
    })
    .on("POST", PATHS.batchRead("contacts"), batchReadHandler(contacts))
    .on("POST", PATHS.batchRead("companies"), batchReadHandler(companies));
}

describe("getDeal", () => {
  it("reads the deal with description, companies, and labelled contacts in association order", async () => {
    const fake = standardDealFake();
    const deal = await clientFor(fake).getDeal("1001");

    expect(deal).toMatchObject({
      id: "1001",
      name: "Acme renewal 2026",
      description: "Three-year renewal.\nIncludes onboarding.",
      stageLabel: "Closed Won",
      isClosedWon: true,
      contactsTruncated: false,
      company: { id: "9001", primary: true },
    });
    expect(deal.companies.map((c) => [c.id, c.name, c.primary])).toEqual([
      ["9002", "Acme Holdings", false],
      ["9001", "Acme Corp", true],
    ]);
    expect(deal.contacts).toEqual([
      { id: "502", email: "bob@acme.example", url: "https://app.hubspot.com/contacts/123456/record/0-1/502", associationLabels: ["Decision maker"] },
      {
        id: "501",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@acme.example",
        jobTitle: "CTO",
        phone: "+1 555 0100",
        url: "https://app.hubspot.com/contacts/123456/record/0-1/501",
        associationLabels: ["Champion"],
      },
    ]);

    const [dealRead] = fake.callsTo("GET", PATHS.deal("1001"));
    expect(dealRead!.url.searchParams.get("properties")).toBe(
      "dealname,amount,deal_currency_code,closedate,pipeline,dealstage,hs_lastmodifieddate,description",
    );
    expect(dealRead!.url.searchParams.get("archived")).toBe("false");
    expect(fake.callsTo("POST", PATHS.batchRead("contacts"))[0]!.body).toEqual({
      inputs: [{ id: "502" }, { id: "501" }, { id: "599" }],
      properties: ["firstname", "lastname", "email", "jobtitle", "phone"],
      propertiesWithHistory: [],
    });
    // Every record carried its own url, so the account lookup was never needed.
    expect(fake.callsTo("GET", PATHS.account)).toHaveLength(0);
  });

  it("skips batch reads when the deal has no associations", async () => {
    const fake = fakeWithPipelines()
      .on("GET", PATHS.deal("1002"), { body: DEAL_1002 })
      .on("GET", PATHS.dealAssociations("1002", "contacts"), { body: { results: [] } })
      .on("GET", PATHS.dealAssociations("1002", "companies"), { body: { results: [] } });
    const deal = await clientFor(fake).getDeal("1002");
    expect(deal).toMatchObject({ companies: [], contacts: [], contactsTruncated: false });
    expect(deal).not.toHaveProperty("company");
    expect(deal).not.toHaveProperty("description");
    expect(fake.calls.some((c) => c.path.endsWith("/batch/read"))).toBe(false);
  });

  it("follows association paging and chunks contact reads at 100", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(10_000 + i));
    const contacts = new Map(ids.map((id) => [id, contactRecord(id, { email: `c${id}@example.com` })]));
    const fake = standardDealFake()
      .on("GET", PATHS.dealAssociations("1001", "contacts"), (call) => {
        const start = Number(call.url.searchParams.get("after") ?? 0);
        const page = ids.slice(start, start + 100).map((id) => association(Number(id), [UNLABELED_DEAL_CONTACT]));
        const next = start + 100 < ids.length ? { next: { after: String(start + 100), link: "ignored" } } : undefined;
        return { body: { results: page, ...(next ? { paging: next } : {}) } };
      })
      .on("POST", PATHS.batchRead("contacts"), batchReadHandler(contacts));

    const deal = await clientFor(fake).getDeal("1001");
    expect(deal.contacts.map((c) => c.id)).toEqual(ids);
    expect(deal.contactsTruncated).toBe(false);
    const pages = fake.callsTo("GET", PATHS.dealAssociations("1001", "contacts"));
    expect(pages.map((p) => p.url.searchParams.get("after"))).toEqual([null, "100", "200"]);
    const reads = fake.callsTo("POST", PATHS.batchRead("contacts"));
    expect(reads.map((r) => r.body.inputs.length)).toEqual([100, 100, 50]);
  });

  it("stops at 500 contacts and reports truncation", async () => {
    const ids = Array.from({ length: 650 }, (_, i) => String(20_000 + i));
    const contacts = new Map(ids.map((id) => [id, contactRecord(id, { firstname: `C${id}` })]));
    const fake = standardDealFake()
      .on("GET", PATHS.dealAssociations("1001", "contacts"), (call) => {
        const start = Number(call.url.searchParams.get("after") ?? 0);
        // Pages of 120 do not line up with the cap.
        const page = ids.slice(start, start + 120).map((id) => association(Number(id), [UNLABELED_DEAL_CONTACT]));
        return { body: { results: page, paging: start + 120 < ids.length ? { next: { after: String(start + 120) } } : undefined } };
      })
      .on("POST", PATHS.batchRead("contacts"), batchReadHandler(contacts));

    const deal = await clientFor(fake).getDeal("1001");
    expect(deal.contacts).toHaveLength(500);
    expect(deal.contacts.at(-1)!.id).toBe(ids[499]);
    expect(deal.contactsTruncated).toBe(true);
    expect(fake.callsTo("GET", PATHS.dealAssociations("1001", "contacts"))).toHaveLength(5);
    expect(fake.callsTo("POST", PATHS.batchRead("contacts")).map((r) => r.body.inputs.length)).toEqual([100, 100, 100, 100, 100]);
  });

  it("reports truncation when exactly 500 contacts are read and HubSpot offers another page", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => String(30_000 + i));
    const contacts = new Map(ids.map((id) => [id, contactRecord(id, {})]));
    const fake = standardDealFake()
      .on("GET", PATHS.dealAssociations("1001", "contacts"), (call) => {
        const start = Number(call.url.searchParams.get("after") ?? 0);
        const page = ids.slice(start, start + 100).map((id) => association(Number(id), [UNLABELED_DEAL_CONTACT]));
        return { body: { results: page, paging: { next: { after: String(start + 100) } } } };
      })
      .on("POST", PATHS.batchRead("contacts"), batchReadHandler(contacts));
    const deal = await clientFor(fake).getDeal("1001");
    expect(deal.contacts).toHaveLength(500);
    expect(deal.contactsTruncated).toBe(true);
  });

  it("throws HubSpotNotFoundError for a missing deal", async () => {
    const fake = fakeWithPipelines().on("GET", PATHS.deal("404404"), {
      status: 404,
      body: { status: "error", message: "Object not found.  objectId are usually numeric.", category: "OBJECT_NOT_FOUND" },
    });
    const error = await clientFor(fake).getDeal("404404").catch((e) => e);
    expect(error).toBeInstanceOf(HubSpotNotFoundError);
    expect(error).toMatchObject({ status: 404, retryable: false, message: "HubSpot deal read failed (HTTP 404)" });
  });

  it("treats an archived deal as not found", async () => {
    const fake = fakeWithPipelines().on("GET", PATHS.deal("1001"), { body: { ...DEAL_1001, archived: true } });
    await expect(clientFor(fake).getDeal("1001")).rejects.toBeInstanceOf(HubSpotNotFoundError);
  });

  it("rejects non-numeric deal IDs before any request", async () => {
    const fake = fakeWithPipelines();
    const client = clientFor(fake);
    for (const id of ["", "abc", "12/../34", "1 2", " 1001", "1001?x=1"]) {
      await expect(client.getDeal(id)).rejects.toBeInstanceOf(ConnectorScopeError);
      await expect(client.checkDeal(id)).rejects.toBeInstanceOf(ConnectorScopeError);
    }
    await expect(client.getDeal(1001 as unknown as string)).rejects.toBeInstanceOf(ConnectorScopeError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("record URLs", () => {
  const noUrl = (record: object) => { const { url: _url, ...rest } = record as { url?: unknown }; return rest; };

  function fakeWithoutUrls(account: { status?: number; body?: unknown }) {
    return fakeWithPipelines()
      .on("GET", PATHS.deal("1001"), { body: noUrl(DEAL_1001) })
      .on("GET", PATHS.dealAssociations("1001", "contacts"), { body: { results: [association(501, [UNLABELED_DEAL_CONTACT])] } })
      .on("GET", PATHS.dealAssociations("1001", "companies"), { body: { results: [association(9001, [PRIMARY_DEAL_COMPANY])] } })
      .on("POST", PATHS.batchRead("contacts"), batchReadHandler(new Map([["501", noUrl(contactRecord("501", {}))]])))
      .on("POST", PATHS.batchRead("companies"), batchReadHandler(new Map([["9001", noUrl(companyRecord("9001", "Acme"))]])))
      .on("GET", PATHS.account, account);
  }

  it("builds URLs from account details when records carry none, looking the account up once", async () => {
    const fake = fakeWithoutUrls({ body: { ...ACCOUNT_DETAILS, uiDomain: "app-eu1.hubspot.com" } });
    const client = clientFor(fake);
    const deal = await client.getDeal("1001");
    expect(deal.url).toBe("https://app-eu1.hubspot.com/contacts/123456/record/0-3/1001");
    expect(deal.companies[0]!.url).toBe("https://app-eu1.hubspot.com/contacts/123456/record/0-2/9001");
    expect(deal.contacts[0]!.url).toBe("https://app-eu1.hubspot.com/contacts/123456/record/0-1/501");
    await client.getDeal("1001");
    expect(fake.callsTo("GET", PATHS.account)).toHaveLength(1);
  });

  it("leaves URLs undefined when the account lookup is refused, and does not ask again", async () => {
    const fake = fakeWithoutUrls({ status: 403, body: { status: "error", category: "MISSING_SCOPES" } });
    const client = clientFor(fake);
    const deal = await client.getDeal("1001");
    expect(deal).not.toHaveProperty("url");
    expect(deal.companies[0]).not.toHaveProperty("url");
    await client.getDeal("1001");
    expect(fake.callsTo("GET", PATHS.account)).toHaveLength(1);
  });

  it("retries the account lookup after a transient failure", async () => {
    const fake = fakeWithoutUrls({ status: 503 });
    const client = clientFor(fake);
    expect((await client.getDeal("1001")).url).toBeUndefined();
    fake.on("GET", PATHS.account, { body: ACCOUNT_DETAILS });
    expect((await client.getDeal("1001")).url).toBe("https://app.hubspot.com/contacts/123456/record/0-3/1001");
    expect(fake.callsTo("GET", PATHS.account)).toHaveLength(2);
  });

  it("ignores a record url that still contains a template placeholder", async () => {
    const fake = fakeWithoutUrls({ status: 403 })
      .on("GET", PATHS.deal("1001"), { body: { ...DEAL_1001, url: "https://app.hubspot.com/contacts/{HubId}/record/0-3/1001" } });
    expect((await clientFor(fake).getDeal("1001")).url).toBeUndefined();
  });
});

describe("checkDeal", () => {
  const healthFake = (response: { status?: number; body?: unknown; headers?: Record<string, string> }) =>
    fakeWithPipelines().on("GET", PATHS.deal("1001"), response);

  it("returns ok with the stage's closed-won flag from one minimal deal read", async () => {
    const fake = healthFake({ body: dealRecord("1001", { dealname: "Acme", pipeline: "88001", dealstage: "Partner_Won", hs_lastmodifieddate: "2026-11-01T00:00:00Z" }) });
    await expect(clientFor(fake).checkDeal("1001")).resolves.toEqual({
      status: "ok",
      name: "Acme",
      stageId: "Partner_Won",
      isClosedWon: true,
      modifiedAt: "2026-11-01T00:00:00Z",
    });
    const reads = fake.callsTo("GET", PATHS.deal("1001"));
    expect(reads).toHaveLength(1);
    expect(reads[0]!.url.searchParams.get("properties")).toBe("dealname,pipeline,dealstage,hs_lastmodifieddate");
  });

  it.each([
    [{ status: 404, body: { category: "OBJECT_NOT_FOUND" } }, { status: "notFound" }],
    [{ status: 200, body: { ...DEAL_1001, archived: true } }, { status: "notFound" }],
    [{ status: 401, body: { category: "INVALID_AUTHENTICATION" } }, { status: "reconnectRequired" }],
    [{ status: 403, body: { category: "MISSING_SCOPES" } }, { status: "forbidden" }],
    [{ status: 429, body: { errorType: "RATE_LIMIT", policyName: "TEN_SECONDLY_ROLLING" } }, { status: "unavailable", retryAfterMs: 10_000 }],
    [{ status: 429, body: { errorType: "RATE_LIMIT", policyName: "DAILY" } }, { status: "unavailable" }],
    [{ status: 502 }, { status: "unavailable" }],
    [{ status: 503, headers: { "retry-after": "7" } }, { status: "unavailable", retryAfterMs: 7_000 }],
  ])("maps %o to %o", async (response, expected) => {
    await expect(clientFor(healthFake(response)).checkDeal("1001")).resolves.toEqual(expected);
  });

  it("maps network failures to unavailable", async () => {
    const client = createHubSpotClient({
      auth: { type: "service-key", key: SERVICE_KEY },
      fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
    });
    await expect(client.checkDeal("1001")).resolves.toEqual({ status: "unavailable" });
  });

  it("maps a pipeline read failure after a good deal read", async () => {
    const fake = healthFake({ body: DEAL_1001 }).on("GET", PATHS.pipelines, { status: 500 });
    await expect(clientFor(fake).checkDeal("1001")).resolves.toEqual({ status: "unavailable" });
  });

  it("still rejects with the caller's abort", async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = healthFake({ body: DEAL_1001 });
    await expect(clientFor(fake).checkDeal("1001", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
