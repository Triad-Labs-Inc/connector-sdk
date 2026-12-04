import { describe, expect, it } from "vitest";
import { ConnectorScopeError, HubSpotNotFoundError, createHubSpotClient } from "../src/index.js";
import { SERVICE_KEY, createFakeHubSpot, type FakeHubSpot } from "./fake-hubspot.js";
import { ACCOUNT_DETAILS, PATHS, companyRecord, contactRecord, searchResponse } from "./fixtures.js";

function clientFor(fake: FakeHubSpot) {
  return createHubSpotClient({ auth: { type: "service-key", key: SERVICE_KEY }, fetch: fake.fetch });
}

const ADA = contactRecord("501", { firstname: "Ada", lastname: "Lovelace", email: "ada@acme.example", jobtitle: "CTO", phone: "+1 555 0100" });
const GRACE = contactRecord("502", { firstname: "Grace", lastname: "Hopper", email: "grace@acme.example" });
const BOB = contactRecord("503", { email: "bob@acme.example" });

describe("listCompanyContacts", () => {
  it("searches contacts associated with the company and maps them like deal contacts", async () => {
    const fake = createFakeHubSpot().on("POST", PATHS.contactSearch, { body: searchResponse([GRACE, ADA, BOB]) });
    const result = await clientFor(fake).listCompanyContacts("9001");

    const [search] = fake.callsTo("POST", PATHS.contactSearch);
    expect(search!.body).toEqual({
      filterGroups: [{ filters: [{ propertyName: "associations.company", operator: "EQ", value: "9001" }] }],
      properties: ["firstname", "lastname", "email", "jobtitle", "phone"],
      sorts: [{ propertyName: "lastname", direction: "ASCENDING" }],
      limit: 50,
    });
    expect(result).toEqual({
      total: 3,
      contacts: [
        { id: "502", firstName: "Grace", lastName: "Hopper", email: "grace@acme.example", url: "https://app.hubspot.com/contacts/123456/record/0-1/502", associationLabels: [] },
        {
          id: "501",
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@acme.example",
          jobTitle: "CTO",
          phone: "+1 555 0100",
          url: "https://app.hubspot.com/contacts/123456/record/0-1/501",
          associationLabels: [],
        },
        { id: "503", email: "bob@acme.example", url: "https://app.hubspot.com/contacts/123456/record/0-1/503", associationLabels: [] },
      ],
    });
    // A non-empty page proves the company exists; no company read, no account lookup.
    expect(fake.calls.map((c) => c.path)).toEqual([PATHS.contactSearch]);
  });

  it("sends a trimmed query and drops a blank one", async () => {
    const fake = createFakeHubSpot().on("POST", PATHS.contactSearch, { body: searchResponse([ADA]) });
    const client = clientFor(fake);
    await client.listCompanyContacts("9001", { query: "  lovelace  " });
    await client.listCompanyContacts("9001", { query: "   " });
    const [filtered, blank] = fake.callsTo("POST", PATHS.contactSearch);
    expect(filtered!.body.query).toBe("lovelace");
    expect(filtered!.body.filterGroups).toEqual([{ filters: [{ propertyName: "associations.company", operator: "EQ", value: "9001" }] }]);
    expect(blank!.body).not.toHaveProperty("query");
  });

  it("returns an empty list for a known company with no matching contacts", async () => {
    const fake = createFakeHubSpot()
      .on("POST", PATHS.contactSearch, { body: searchResponse([]) })
      .on("GET", PATHS.company("9001"), { body: companyRecord("9001", "Acme Corp") });
    const result = await clientFor(fake).listCompanyContacts("9001", { query: "nobody" });
    expect(result).toEqual({ contacts: [], total: 0 });
    const [companyRead] = fake.callsTo("GET", PATHS.company("9001"));
    expect(companyRead!.url.searchParams.get("archived")).toBe("false");
    expect(companyRead!.url.searchParams.has("properties")).toBe(false);
  });

  it("clamps limit to 1..200 with a default of 50", async () => {
    const fake = createFakeHubSpot().on("POST", PATHS.contactSearch, { body: searchResponse([ADA]) });
    const client = clientFor(fake);
    for (const limit of [0, -5, 500, 25.7, Number.NaN, undefined]) await client.listCompanyContacts("9001", { limit });
    expect(fake.callsTo("POST", PATHS.contactSearch).map((c) => c.body.limit)).toEqual([1, 1, 200, 25, 50, 50]);
  });

  it("round-trips the paging cursor", async () => {
    const fake = createFakeHubSpot().on("POST", PATHS.contactSearch, (call) => ({
      body: call.body.after === "2"
        ? searchResponse([BOB], { total: 3 })
        : searchResponse([GRACE, ADA], { total: 3, paging: { next: { after: "2", link: "ignored" } } }),
    }));
    const client = clientFor(fake);
    const first = await client.listCompanyContacts("9001", { limit: 2 });
    expect(first.after).toBe("2");
    expect(first.total).toBe(3);
    expect(first.contacts.map((c) => c.id)).toEqual(["502", "501"]);
    const second = await client.listCompanyContacts("9001", { limit: 2, after: first.after });
    expect(fake.callsTo("POST", PATHS.contactSearch)[1]!.body.after).toBe("2");
    expect(second.after).toBeUndefined();
    expect(second.contacts.map((c) => c.id)).toEqual(["503"]);
  });

  it("builds contact URLs from the account details when HubSpot omits them", async () => {
    const { url: _, ...withoutUrl } = ADA;
    const fake = createFakeHubSpot()
      .on("POST", PATHS.contactSearch, { body: searchResponse([withoutUrl]) })
      .on("GET", PATHS.account, { body: ACCOUNT_DETAILS });
    const { contacts } = await clientFor(fake).listCompanyContacts("9001");
    expect(contacts[0]!.url).toBe("https://app.hubspot.com/contacts/123456/record/0-1/501");
  });

  it("rejects a non-numeric company ID and bad input before any request", async () => {
    const fake = createFakeHubSpot();
    const client = clientFor(fake);
    for (const id of ["", "abc", "12/../34", 42 as unknown as string]) {
      await expect(client.listCompanyContacts(id)).rejects.toBeInstanceOf(ConnectorScopeError);
    }
    await expect(client.listCompanyContacts("9001", { query: 5 as unknown as string })).rejects.toBeInstanceOf(ConnectorScopeError);
    await expect(client.listCompanyContacts("9001", null as never)).rejects.toBeInstanceOf(ConnectorScopeError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("listCompanyContacts: company read after an empty page", () => {
  it("throws HubSpotNotFoundError for a company HubSpot does not have, or has archived", async () => {
    const missing = createFakeHubSpot()
      .on("POST", PATHS.contactSearch, { body: searchResponse([]) })
      .on("GET", PATHS.company("9999"), { status: 404, body: { status: "error", message: "Object not found.", category: "OBJECT_NOT_FOUND" } });
    const error = await clientFor(missing).listCompanyContacts("9999").catch((e) => e);
    expect(error).toBeInstanceOf(HubSpotNotFoundError);
    expect(error).toMatchObject({ status: 404, retryable: false, message: "HubSpot company read failed (HTTP 404)" });

    const archived = createFakeHubSpot()
      .on("POST", PATHS.contactSearch, { body: searchResponse([]) })
      .on("GET", PATHS.company("9002"), { body: { ...companyRecord("9002", "Gone"), archived: true } });
    await expect(clientFor(archived).listCompanyContacts("9002")).rejects.toBeInstanceOf(HubSpotNotFoundError);
  });

  it("maps other company read failures like any other read", async () => {
    const fake = createFakeHubSpot()
      .on("POST", PATHS.contactSearch, { body: searchResponse([]) })
      .on("GET", PATHS.company("9001"), { status: 503 });
    await expect(clientFor(fake).listCompanyContacts("9001")).rejects.toMatchObject({
      status: 503,
      retryable: true,
      message: "HubSpot company read failed (HTTP 503)",
    });
  });
});
