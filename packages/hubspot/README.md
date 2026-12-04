# `@triadlabs/connectors-hubspot`

Read-only HubSpot CRM plumbing that hands records to **your** code. Plumbing,
not a silo.

The package reads deals, their companies, and their contacts with a HubSpot
Service Key the customer creates, and returns plain typed objects. It does not
store anything, schedule anything, or make you query through a Triad service.
`renderDealDocument` turns a deal into the same `ConnectorDocument` the Google
Drive connector produces, so a deal can go straight into your document store or
an agent's context.

- Search deals by name, optionally only closed-won, for a picker
- Read one deal with its companies and contacts (association labels included)
- List a company's contacts, filtered by name or email, for a person picker
- A cheap, non-throwing "can we still read this deal?" health check
- Verify a freshly pasted key, including which scopes are missing
- Deterministic Markdown rendering with a SHA-256 `contentHash`
- Uses HubSpot's date-based API (`2026-09`); no HubSpot SDK, no runtime
  dependencies beyond `@triadlabs/connectors-core`

Everything is read-only. Requires Node.js >= 20. ESM only.

## Install

```sh
npm install @triadlabs/connectors-hubspot
```

`ConnectorDocument` and the shared error classes are re-exported, so you do not
need to install `@triadlabs/connectors-core` separately.

## Customer setup: create a Service Key

The customer's HubSpot admin (Super Admin, or a user with the *Developer tools
access* permission) creates a key and pastes it into your app:

1. In HubSpot, open **Development** in the main navigation.
2. In the left sidebar, open **Keys** → **Service keys**.
3. Click **Create service key** and enter a name (for example, your app's name).
4. Click **Add new scope** and tick exactly these read scopes, then **Update**:
   - `crm.objects.deals.read`
   - `crm.objects.companies.read`
   - `crm.objects.contacts.read`
5. Click **Create** and confirm.
6. Open the key, click **Show**, then **Copy**, and paste it into your app.

The scopes are exported as `HUBSPOT_READ_SCOPES` if you want to show them in
your own setup screen. Store the key like any other secret; this package never
logs it or puts it in error messages.

## Quick start

```ts
import { createHubSpotClient, renderDealDocument } from "@triadlabs/connectors-hubspot";

const hubspot = createHubSpotClient({
  auth: { type: "service-key", key: storedKey },
});

// Right after the admin pastes the key:
const check = await hubspot.verify();
// { status: "ok", hubId?: "123456" } | { status: "invalidKey" }
// | { status: "missingScopes", scopes: [...] } | { status: "unavailable", retryAfterMs? }

// Picker: closed-won deals matching what the user typed, with their company.
const { deals, after } = await hubspot.searchDeals({
  query: "acme",
  stage: "closedWon",
  include: ["company"],
  limit: 10,
});

// One deal with companies and contacts, rendered for an agent.
const deal = await hubspot.getDeal(deals[0].id);
const document = renderDealDocument(deal);
// document.markdown, document.contentHash — store them wherever you want.

// Person picker: contacts at the deal's primary company.
const { contacts } = await hubspot.listCompanyContacts(deal.company!.id, { query: "ada" });

// Later: is the saved deal still readable?
const health = await hubspot.checkDeal(deal.id);
// "ok" | "notFound" | "reconnectRequired" | "forbidden" | "unavailable"
```

## API

### `createHubSpotClient(options)`

```ts
createHubSpotClient({
  auth: { type: "service-key", key: string },
  fetch?: typeof fetch,   // default globalThis.fetch
  timeoutMs?: number,     // per request, default 30_000, combined with your signal
  now?: () => number,     // clock for the pipeline cache, default Date.now
}): HubSpotClient
```

The key is sent as `Authorization: Bearer <key>` to `https://api.hubapi.com`.
An empty or malformed key, or an unknown `auth.type`, throws
`ConnectorAuthError` immediately. `auth` is a discriminated union so OAuth can
be added later as a second credential type on the same client.

Every method takes an `AbortSignal` (`options.signal`, or `input.signal` for
`searchDeals` and `listCompanyContacts`). Aborting rejects with your abort reason, untouched.

### `verify(options?)`

One `limit=1` list read each for deals, companies, and contacts. Any 401 gives
`invalidKey`; a 403 on an object puts that object's scope in `missingScopes`
(all missing scopes are reported); rate limits, 5xx, and network failures give
`unavailable`. On success it also tries `GET /account-info/2026-09/details` to
learn the hub ID. HubSpot documents that endpoint with the `oauth` scope, so a
Service Key may be refused; `hubId` is then undefined and `verify` still
returns `ok`.

### `searchDeals(input?)`

| Field | Meaning |
| --- | --- |
| `query` | Free text, trimmed. Empty means no text filter. |
| `stage` | `"closedWon"` or `"any"` (default). |
| `pipelineId` | Only deals in this pipeline. |
| `include` | `["company"]` adds each deal's primary company. |
| `limit` | Default 10, clamped to 1–200. |
| `after` | The `after` cursor from a previous result. |

Returns `{ deals, after?, total? }`, sorted by close date, newest first, with
or without a query (HubSpot's own default is oldest-created first).

Closed-won is not a fixed stage ID: pipelines and stages differ per account.
The client reads the deal pipelines and treats every stage whose probability is
exactly 1 as closed-won. If the account (or the requested pipeline) has no such
stage, the result is empty and no search is made. Pipelines are cached per
client for five minutes.

`include: ["company"]` costs two extra calls for the whole page (one batch
association read, one batch company read). The primary company is the one
HubSpot flags as primary; otherwise the first associated company. A deal with
no company simply has no `company`.

### `getDeal(dealId, options?)`

Returns the deal summary plus `description`, `companies` (each with `primary`),
`contacts` (name, title, email, phone, and the deal-to-contact association
labels), in HubSpot's association order. At most 500 contacts are read; beyond
that `contactsTruncated` is `true`. Associated records that HubSpot does not
return in the batch read are skipped. A missing or archived deal throws
`HubSpotNotFoundError`.

### `listCompanyContacts(companyId, input?)`

```ts
listCompanyContacts(
  companyId: string,
  input?: { query?: string; limit?: number; after?: string; signal?: AbortSignal },
): Promise<{ contacts: HubSpotContact[]; after?: string; total?: number }>
```

Every contact associated with the company, for picking a person. Contacts have
the same shape and fields as `getDeal`'s contacts (`id`, `firstName`,
`lastName`, `email`, `jobTitle`, `phone`, `url`); `associationLabels` is always
`[]` here, since labels describe a deal association.

| Field | Meaning |
| --- | --- |
| `query` | Free text, trimmed. Empty means no text filter. |
| `limit` | Default 50, clamped to 1–100. |
| `after` | The `after` cursor from a previous result. |

It is one CRM contact search per page, filtered on `associations.company`, so
paging, `total`, and the text match all come from HubSpot. `query` is HubSpot's
search `query`: it matches first name, last name, and email, and also HubSpot's
other default searchable contact properties (such as phone numbers and the
contact's company name). Results are sorted by last name, A to Z; HubSpot
decides where contacts without a last name fall. Walk `after` to list every
contact; HubSpot's search stops at 10,000 results per query.

A missing, archived, or invisible company throws `HubSpotNotFoundError`. A
search only finds contacts, so when a page comes back empty the client reads
the company once to tell "no contacts" from "no company"; a non-empty page
costs just the search. HubSpot's search index lags writes by a few seconds, so
a contact created or associated moments ago may not be listed yet.

### `checkDeal(dealId, options?)`

One minimal deal read plus the cached pipelines. Never throws for provider
failures:

| HubSpot | Result |
| --- | --- |
| 200 | `{ status: "ok", name, stageId, isClosedWon, modifiedAt }` |
| 404 / archived | `{ status: "notFound" }` |
| 401 | `{ status: "reconnectRequired" }` |
| 403 | `{ status: "forbidden" }` |
| 429, 5xx, network, timeout | `{ status: "unavailable", retryAfterMs? }` |

### `renderDealDocument(deal)`

Pure. Returns a `ConnectorDocument` with `providerDocId: "hubspot:deal:<id>"`,
`mimeType: "text/markdown"`, `url`/`webViewLink` when known, `modifiedAt`,
`providerVersion` (the modified time), Markdown with the deal's fields,
description, companies, and contacts, and `contentHash` (lowercase SHA-256 hex
of the Markdown, exactly as the Drive connector hashes). Modified time, URLs,
and render time are kept out of the Markdown, so the hash changes only when the
deal's content changes. CRM text is escaped so it cannot break the document's
structure.

### Record URLs

`url` comes from the record's own `url` field when HubSpot returns one.
Otherwise the client builds `https://{uiDomain}/contacts/{hubId}/record/{type}/{id}`
if it could read the account details (looked up at most once per client, and
never an error), or leaves `url` undefined.

### IDs

`dealId` and `companyId` must be HubSpot's numeric record IDs; anything else
throws `ConnectorScopeError` before a request is made.

## Errors

`searchDeals`, `getDeal`, and `listCompanyContacts` throw typed errors, catchable with `instanceof`:

| Error | When |
| --- | --- |
| `ConnectorAuthError` | Malformed credentials at construction, or HubSpot answered 401 |
| `ConnectorScopeError` | Invalid input, such as a non-numeric `dealId` or `companyId` |
| `HubSpotNotFoundError` | 404 (a `ConnectorProviderError` with `status: 404`, `retryable: false`) |
| `ConnectorProviderError` | Every other failure, with `status`, `retryable`, and `retryAfterMs` |

`retryable` is true for 408, 429, 477, 5xx, timeouts, and network failures.
`retryAfterMs` comes from a `Retry-After` header when present; for a 429
without one it follows HubSpot's `policyName`: `TEN_SECONDLY_ROLLING` → 10 s,
`DAILY` → undefined (the daily quota resets at midnight in the account's time
zone), anything else → 1 s. Messages look like
`HubSpot deal search failed (HTTP 429)` and never contain the key or a response
body. The package makes no automatic retries: you own retries and scheduling.

## Know before you use

- **Service Keys were still a public beta** in HubSpot's September 2026
  changelog. Behaviour and limits may change.
- **Keys expire on rotation, and your app is not told.** Rotating a key
  ("Rotate and expire later"), or automatic rotation, expires the old key
  within 7 days. HubSpot emails the account's admins, but nothing reaches your
  app; the first sign is `checkDeal` returning `reconnectRequired` or a
  `ConnectorAuthError`. Give the customer a way to paste a new key.
- **Requests share the customer's quotas.** Calls count against the account's
  daily API limit (shared with every other private integration in that
  account) and the search endpoints' limit of five requests per second per
  account. `searchDeals` and `listCompanyContacts` both use search, so debounce
  a picker that searches as the user types. Cache what you can and back off on `retryAfterMs`.
- **HubSpot's documentation says apps distributed to multiple accounts must
  use OAuth.** Service Keys are positioned for a customer's own integrations. OAuth support is planned as a
  second credential type on the same client.
- **Tested against fixtures, not yet a live account.** The behaviour above is
  tested against fixtures built from HubSpot's documentation. Run
  `examples/hubspot-live-check` in the repository against a real account
  before relying on it.

## License

MIT
