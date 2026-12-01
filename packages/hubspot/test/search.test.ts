import { describe, expect, it } from "vitest";
import { createHubSpotClient } from "../src/index.js";
import { SERVICE_KEY, createFakeHubSpot, type FakeHubSpot } from "./fake-hubspot.js";
import {
  DEAL_1001,
  DEAL_1002,
  DEAL_1003,
  PATHS,
  PIPELINES,
  PIPELINES_WITHOUT_CLOSED_WON,
  PRIMARY_DEAL_COMPANY,
  UNLABELED_DEAL_COMPANY,
  association,
  batchReadHandler,
  companyRecord,
  fakeWithPipelines,
  searchResponse,
} from "./fixtures.js";

function clientFor(fake: FakeHubSpot, now?: () => number) {
  return createHubSpotClient({ auth: { type: "service-key", key: SERVICE_KEY }, fetch: fake.fetch, now });
}

describe("searchDeals: closed-won resolution", () => {
  it("filters on every probability-1 stage across pipelines, lowercased, with the original ID kept", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([DEAL_1001, DEAL_1002]) });
    const result = await clientFor(fake).searchDeals({ stage: "closedWon" });

    const [search] = fake.callsTo("POST", PATHS.search);
    expect(search!.body.filterGroups).toEqual([
      { filters: [{ propertyName: "dealstage", operator: "IN", values: ["closedwon", "partner_won", "Partner_Won"] }] },
    ]);
    expect(result.deals.map((d) => [d.id, d.stageLabel, d.pipelineLabel, d.isClosedWon])).toEqual([
      ["1001", "Closed Won", "Sales Pipeline", true],
      ["1002", "Partner Won", "Partner pipeline", true],
    ]);
  });

  it("limits closed-won stages to the requested pipeline and adds a pipeline filter", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([DEAL_1002]) });
    await clientFor(fake).searchDeals({ stage: "closedWon", pipelineId: "88001" });

    const [search] = fake.callsTo("POST", PATHS.search);
    expect(search!.body.filterGroups).toEqual([
      {
        filters: [
          { propertyName: "dealstage", operator: "IN", values: ["partner_won", "Partner_Won"] },
          { propertyName: "pipeline", operator: "EQ", value: "88001" },
        ],
      },
    ]);
  });

  it("returns an empty result without searching when the account has no closed-won stage", async () => {
    const fake = fakeWithPipelines(PIPELINES_WITHOUT_CLOSED_WON);
    const result = await clientFor(fake).searchDeals({ stage: "closedWon", query: "acme" });
    expect(result).toEqual({ deals: [], total: 0 });
    expect(fake.callsTo("POST", PATHS.search)).toHaveLength(0);
  });

  it("returns an empty result without searching when the requested pipeline is unknown", async () => {
    const fake = fakeWithPipelines();
    const result = await clientFor(fake).searchDeals({ stage: "closedWon", pipelineId: "nope" });
    expect(result.deals).toEqual([]);
    expect(fake.callsTo("POST", PATHS.search)).toHaveLength(0);
  });

  it("treats probability strings like \"1\" as closed-won and ignores \"0.99\" and missing metadata", async () => {
    const fake = fakeWithPipelines({
      results: [{ id: "p", label: "P", stages: [
        { id: "a", label: "A", metadata: { probability: "1" } },
        { id: "b", label: "B", metadata: { probability: "0.99" } },
        { id: "c", label: "C" },
        { id: "d", label: "D", metadata: { probability: "" } },
      ] }],
    }).on("POST", PATHS.search, { body: searchResponse([]) });
    await clientFor(fake).searchDeals({ stage: "closedWon" });
    expect(fake.callsTo("POST", PATHS.search)[0]!.body.filterGroups[0].filters[0].values).toEqual(["a"]);
  });
});

describe("searchDeals: request body and paging", () => {
  it("sends free text as query, requests only mapped properties, and keeps HubSpot's order", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([]) });
    await clientFor(fake).searchDeals({ query: "  Acme  " });
    const [search] = fake.callsTo("POST", PATHS.search);
    expect(search!.body).toEqual({
      query: "Acme",
      filterGroups: [],
      properties: ["dealname", "amount", "deal_currency_code", "closedate", "pipeline", "dealstage", "hs_lastmodifieddate"],
      sorts: [{ propertyName: "closedate", direction: "DESCENDING" }],
      limit: 10,
    });
  });

  it("sorts by close date descending and drops a blank query", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([]) });
    const client = clientFor(fake);
    await client.searchDeals({ query: "   " });
    await client.searchDeals({ pipelineId: "default" });
    const [blank, filtered] = fake.callsTo("POST", PATHS.search);
    expect(blank!.body.query).toBeUndefined();
    expect(blank!.body.sorts).toEqual([{ propertyName: "closedate", direction: "DESCENDING" }]);
    expect(filtered!.body.filterGroups).toEqual([{ filters: [{ propertyName: "pipeline", operator: "EQ", value: "default" }] }]);
  });

  it("clamps limit to 1..200", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([]) });
    const client = clientFor(fake);
    for (const limit of [0, -5, 500, 25.7, Number.NaN]) await client.searchDeals({ limit });
    expect(fake.callsTo("POST", PATHS.search).map((c) => c.body.limit)).toEqual([1, 1, 200, 25, 10]);
  });

  it("round-trips the paging cursor", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, (call) => ({
      body: call.body.after === "10"
        ? searchResponse([DEAL_1003], { total: 11 })
        : searchResponse([DEAL_1001], { total: 11, paging: { next: { after: "10", link: "ignored" } } }),
    }));
    const client = clientFor(fake);
    const first = await client.searchDeals({ limit: 1 });
    expect(first.after).toBe("10");
    expect(first.total).toBe(11);
    const second = await client.searchDeals({ limit: 1, after: first.after });
    expect(fake.callsTo("POST", PATHS.search)[1]!.body.after).toBe("10");
    expect(second.after).toBeUndefined();
    expect(second.deals.map((d) => d.id)).toEqual(["1003"]);
  });

  it("maps deal fields defensively", async () => {
    const fake = fakeWithPipelines().on("POST", PATHS.search, {
      body: searchResponse([DEAL_1001, DEAL_1002, DEAL_1003, {
        id: "1004",
        properties: { dealname: "Orphan", pipeline: "gone", dealstage: "mystery" },
        updatedAt: "2026-01-01T00:00:00Z",
      }]),
    });
    const { deals } = await clientFor(fake).searchDeals();
    expect(deals[0]).toEqual({
      id: "1001",
      name: "Acme renewal 2026",
      url: "https://app.hubspot.com/contacts/123456/record/0-3/1001",
      modifiedAt: "2026-11-01T09:30:00Z",
      amount: 12500.5,
      currency: "USD",
      closeDate: "2026-10-15T00:00:00Z",
      pipelineId: "default",
      pipelineLabel: "Sales Pipeline",
      stageId: "closedwon",
      stageLabel: "Closed Won",
      isClosedWon: true,
    });
    expect(deals[1]).not.toHaveProperty("amount"); // empty string
    expect(deals[1]).not.toHaveProperty("currency");
    expect(deals[2]!.amount).toBeUndefined(); // not a number
    expect(deals[2]!.modifiedAt).toBe("2026-11-02T10:00:00Z"); // falls back to updatedAt
    expect(deals[2]).not.toHaveProperty("closeDate");
    expect(deals[3]).toMatchObject({ pipelineLabel: "gone", stageLabel: "mystery", isClosedWon: false });
  });
});

describe("searchDeals: company enrichment", () => {
  function enrichmentFake() {
    const companies = new Map<string, unknown>([
      ["9001", companyRecord("9001", "Acme Corp", "acme.example")],
      ["9002", companyRecord("9002", "Acme Holdings")],
      ["9003", companyRecord("9003", "Globex")],
    ]);
    return fakeWithPipelines()
      .on("POST", PATHS.search, { body: searchResponse([DEAL_1001, DEAL_1002, DEAL_1003]) })
      .on("POST", PATHS.dealCompanyBatch, {
        status: 207,
        body: {
          status: "COMPLETE",
          results: [
            // 1001: the primary company is not the first association.
            { from: { id: "1001" }, to: [association(9002, [UNLABELED_DEAL_COMPANY]), association(9001, [UNLABELED_DEAL_COMPANY, PRIMARY_DEAL_COMPANY])] },
            // 1002: no primary flag, so the first association wins.
            { from: { id: "1002" }, to: [association(9003, [UNLABELED_DEAL_COMPANY]), association(9002, [UNLABELED_DEAL_COMPANY])] },
          ],
          // 1003 has no company: HubSpot reports it as an error in a multi-status response.
          numErrors: 1,
          errors: [{ status: "error", category: "OBJECT_NOT_FOUND", message: "No associations found", context: { fromObjectId: ["1003"] } }],
          startedAt: "2026-11-30T00:00:00Z",
          completedAt: "2026-11-30T00:00:01Z",
        },
      })
      .on("POST", PATHS.batchRead("companies"), batchReadHandler(companies));
  }

  it("adds the primary company with two extra calls for the whole page", async () => {
    const fake = enrichmentFake();
    const { deals } = await clientFor(fake).searchDeals({ include: ["company"] });

    expect(deals[0]!.company).toEqual({
      id: "9001",
      name: "Acme Corp",
      domain: "acme.example",
      url: "https://app.hubspot.com/contacts/123456/record/0-2/9001",
      primary: true,
    });
    expect(deals[1]!.company).toMatchObject({ id: "9003", name: "Globex", primary: false });
    expect(deals[2]!.company).toBeUndefined();

    expect(fake.callsTo("POST", PATHS.dealCompanyBatch)).toHaveLength(1);
    expect(fake.callsTo("POST", PATHS.dealCompanyBatch)[0]!.body).toEqual({ inputs: [{ id: "1001" }, { id: "1002" }, { id: "1003" }] });
    const companyReads = fake.callsTo("POST", PATHS.batchRead("companies"));
    expect(companyReads).toHaveLength(1);
    expect(companyReads[0]!.body).toEqual({ inputs: [{ id: "9001" }, { id: "9003" }], properties: ["name", "domain"], propertiesWithHistory: [] });
  });

  it("makes no association calls without include or with an empty page", async () => {
    const fake = enrichmentFake();
    await clientFor(fake).searchDeals();
    const empty = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([]) });
    await clientFor(empty).searchDeals({ include: ["company"] });
    expect(fake.callsTo("POST", PATHS.dealCompanyBatch)).toHaveLength(0);
    expect(empty.callsTo("POST", PATHS.dealCompanyBatch)).toHaveLength(0);
  });

  it("skips the company read when no deal on the page has a company", async () => {
    const fake = fakeWithPipelines()
      .on("POST", PATHS.search, { body: searchResponse([DEAL_1003]) })
      .on("POST", PATHS.dealCompanyBatch, { status: 207, body: { status: "COMPLETE", results: [], numErrors: 1, errors: [{}] } });
    const { deals } = await clientFor(fake).searchDeals({ include: ["company"] });
    expect(deals[0]!.company).toBeUndefined();
    expect(fake.callsTo("POST", PATHS.batchRead("companies"))).toHaveLength(0);
  });
});

describe("pipeline cache", () => {
  it("reuses pipelines for five minutes by the injected clock, then refetches", async () => {
    let clock = 1_000_000;
    const fake = fakeWithPipelines().on("POST", PATHS.search, { body: searchResponse([]) });
    const client = clientFor(fake, () => clock);
    await client.searchDeals({ stage: "closedWon" });
    clock += 4 * 60_000;
    await client.searchDeals({ stage: "closedWon" });
    expect(fake.callsTo("GET", PATHS.pipelines)).toHaveLength(1);
    clock += 61_000;
    await client.searchDeals({ stage: "closedWon" });
    expect(fake.callsTo("GET", PATHS.pipelines)).toHaveLength(2);
  });

  it("shares one in-flight request between concurrent callers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake = createFakeHubSpot()
      .on("GET", PATHS.pipelines, async () => { await gate; return { body: PIPELINES }; })
      .on("POST", PATHS.search, { body: searchResponse([]) });
    const client = clientFor(fake);
    const pending = Promise.all([client.searchDeals({ stage: "closedWon" }), client.searchDeals({ stage: "closedWon" }), client.searchDeals()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await pending;
    expect(fake.callsTo("GET", PATHS.pipelines)).toHaveLength(1);
  });

  it("does not cache a failed fetch", async () => {
    let failures = 1;
    const fake = createFakeHubSpot()
      .on("GET", PATHS.pipelines, () => (failures-- > 0 ? { status: 503, body: { status: "error" } } : { body: PIPELINES }))
      .on("POST", PATHS.search, { body: searchResponse([]) });
    const client = clientFor(fake);
    await expect(client.searchDeals({ stage: "closedWon" })).rejects.toMatchObject({ status: 503, retryable: true });
    await expect(client.searchDeals({ stage: "closedWon" })).resolves.toBeDefined();
    expect(fake.callsTo("GET", PATHS.pipelines)).toHaveLength(2);
  });

  it("lets one caller abort without cancelling the shared request for others", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake = createFakeHubSpot()
      .on("GET", PATHS.pipelines, async () => { await gate; return { body: PIPELINES }; })
      .on("POST", PATHS.search, { body: searchResponse([DEAL_1001]) });
    const client = clientFor(fake);
    const controller = new AbortController();
    const aborted = client.searchDeals({ stage: "closedWon", signal: controller.signal });
    const other = client.searchDeals({ stage: "closedWon" });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    release();
    await expect(other).resolves.toMatchObject({ deals: [{ id: "1001" }] });
  });
});
