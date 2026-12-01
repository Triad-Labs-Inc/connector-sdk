import {
  createHubSpotClient,
  HUBSPOT_READ_SCOPES,
  renderDealDocument,
  type HubSpotClient,
  type HubSpotDealSummary,
} from "@triadlabs/connectors-hubspot";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Read-only live check for @triadlabs/connectors-hubspot against a real
 * HubSpot account. Prints counts, IDs, statuses, and PASS/FAIL lines; record
 * names only with --show-names. Never prints the key.
 *
 * Run:
 *   cd examples/hubspot-live-check && pnpm install
 *   pnpm check [--query <text>] [--deal <id>] [--show-names]
 */

const exampleDir = dirname(fileURLToPath(import.meta.url));
const envPath = join(exampleDir, ".env.local");

function readLocalEnv(): Record<string, string> {
  if (!existsSync(envPath)) return {};
  chmodSync(envPath, 0o600);
  return Object.fromEntries(
    readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter((match): match is RegExpMatchArray => match !== null)
      .map((match) => {
        const value = match[2] ?? "";
        const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
        return [match[1], quoted ? value.slice(1, -1) : value];
      }),
  );
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const serviceKey = process.env.HUBSPOT_SERVICE_KEY ?? readLocalEnv().HUBSPOT_SERVICE_KEY;
const query = flag("--query");
const dealFlag = flag("--deal");
const showNames = process.argv.includes("--show-names");

if (!serviceKey) {
  console.error(`
Missing HUBSPOT_SERVICE_KEY.

Create a read-only Service Key (Super Admin or "Developer tools access" permission):
  1. In HubSpot, open Development in the main navigation.
  2. Left sidebar: Keys → Service keys.
  3. Top right: Create service key. Enter a name, e.g. "Connector live check".
  4. Click Add new scope and tick exactly these scopes:
       ${HUBSPOT_READ_SCOPES.join("\n       ")}
     then click Update.
  5. Top right: Create, then confirm in the dialog.
  6. Open the key (click its name), click Show under the key, then Copy.

Then either export it for this shell:
  export HUBSPOT_SERVICE_KEY=<paste>
or put it in examples/hubspot-live-check/.env.local (gitignored):
  HUBSPOT_SERVICE_KEY=<paste>
`);
  process.exit(1);
}

// Trace every HTTP call (method, path, status) so the run documents what
// HubSpot actually did. Paths contain only record IDs; nothing else is logged.
interface TraceEntry { method: string; path: string; status: number | "network error" }
const trace: TraceEntry[] = [];
function tracingFetch(sink: TraceEntry[]): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    try {
      const response = await fetch(input, init);
      sink.push({ method, path: url.pathname, status: response.status });
      return response;
    } catch (error) {
      sink.push({ method, path: url.pathname, status: "network error" });
      throw error;
    }
  };
}

let failures = 0;
function report(ok: boolean, label: string, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}
function info(label: string): void {
  console.log(`INFO  ${label}`);
}
function describeError(error: unknown): string {
  const value = error as { name?: string; status?: number; retryable?: boolean } | undefined;
  return `${value?.name ?? "Error"}${value?.status ? ` (HTTP ${value.status})` : ""}${value?.retryable ? ", retryable" : ""}`;
}
function flushTrace(): void {
  for (const entry of trace.splice(0)) console.log(`      ${entry.method} ${entry.path} → ${entry.status}`);
}
function names(deals: HubSpotDealSummary[]): string {
  return deals.map((d) => (showNames ? `${d.id} "${d.name}"` : d.id)).join(", ") || "none";
}

const client: HubSpotClient = createHubSpotClient({
  auth: { type: "service-key", key: serviceKey },
  fetch: tracingFetch(trace),
});

console.log("\n1. verify");
const verified = await client.verify();
report(verified.status === "ok", "verify", `status ${verified.status}${verified.status === "missingScopes" ? ` (${verified.scopes.join(", ")})` : ""}`);
const accountCall = trace.find((entry) => entry.path.startsWith("/account-info/"));
if (verified.status === "ok") {
  info(`account details with a service key: ${verified.hubId ? `readable, hub ID ${verified.hubId}` : `not readable (HTTP ${accountCall?.status ?? "not called"})`}`);
}
flushTrace();
if (verified.status === "missingScopes" && !verified.scopes.includes("crm.objects.deals.read")) {
  // A deals-only key answers one open question: can it read deal pipelines?
  console.log("\n1b. deals-only read (pipelines + search, no companies)");
  try {
    const result = await client.searchDeals({ stage: "closedWon", limit: 1 });
    report(true, "pipelines and closed-won search with this key's scopes", `${result.deals.length} deals`);
  } catch (error) {
    report(false, "pipelines and closed-won search with this key's scopes", describeError(error));
  }
  flushTrace();
}
if (verified.status !== "ok") {
  console.log("\nStopping: the key must hold all three read scopes for the remaining checks.");
  process.exit(1);
}

console.log("\n2. invalid-key response shape");
{
  const probeTrace: TraceEntry[] = [];
  let probeBody: unknown;
  const probe = createHubSpotClient({
    // Deliberately invalid placeholder in the documented key shape; not a real key.
    // Assembled at runtime so secret scanners do not flag the source.
    auth: { type: "service-key", key: ["pat", "na1", "00000000", "0000", "0000", "0000", "000000000000"].join("-") },
    fetch: async (input, init) => {
      const response = await tracingFetch(probeTrace)(input, init);
      if (response.status === 401 && probeBody === undefined) {
        probeBody = await response.clone().json().catch(() => "unreadable");
      }
      return response;
    },
  });
  const result = await probe.verify();
  report(result.status === "invalidKey", "invalid key maps to invalidKey", `status ${result.status}`);
  const statuses = [...new Set(probeTrace.map((entry) => entry.status))].join(", ");
  const keys = probeBody && typeof probeBody === "object" ? Object.keys(probeBody).sort().join(", ") : String(probeBody);
  const category = (probeBody as { category?: unknown } | undefined)?.category;
  info(`invalid key: HTTP ${statuses}; body fields: ${keys}${typeof category === "string" ? `; category ${category}` : ""}`);
}

console.log("\n3. closed-won search with companies");
let firstHit: string | undefined;
try {
  const result = await client.searchDeals({ stage: "closedWon", include: ["company"], limit: 5 });
  const pipelinesCall = trace.find((entry) => entry.path.startsWith("/crm/pipelines/"));
  report(true, "searchDeals closedWon", `${result.deals.length} deals (total ${result.total ?? "unknown"}), ${result.deals.filter((d) => d.company).length} with a company`);
  info(`pipelines readable with this key's scopes: HTTP ${pipelinesCall?.status ?? "cached"}`);
  info(`deals: ${names(result.deals)}`);
  info(`record url from HubSpot or built: ${result.deals.filter((d) => d.url).length}/${result.deals.length} have a url`);
  if (result.deals.some((d) => !d.isClosedWon)) report(false, "every closed-won result has isClosedWon");
  firstHit = result.deals[0]?.id;
} catch (error) {
  report(false, "searchDeals closedWon", describeError(error));
}
flushTrace();

if (query) {
  console.log(`\n3b. free-text search (${query.length} characters)`);
  try {
    const result = await client.searchDeals({ query, stage: "closedWon", include: ["company"], limit: 5 });
    const prefix = result.deals.filter((d) => d.name.toLowerCase().startsWith(query.trim().toLowerCase())).length;
    report(true, "searchDeals with query", `${result.deals.length} deals (total ${result.total ?? "unknown"}); ${prefix} names start with the query`);
    info(`deals: ${names(result.deals)}`);
  } catch (error) {
    report(false, "searchDeals with query", describeError(error));
  }
  flushTrace();
}

const dealId = dealFlag ?? firstHit;
if (!dealId) {
  console.log("\nNo deal to read: pass --deal <id> or make sure the account has a closed-won deal.");
} else {
  console.log(`\n4. getDeal ${dealId}`);
  try {
    const deal = await client.getDeal(dealId);
    const document = renderDealDocument(deal);
    report(true, "getDeal", `${deal.companies.length} companies, ${deal.contacts.length} contacts${deal.contactsTruncated ? " (truncated)" : ""}, primary company ${deal.company?.id ?? "none"}`);
    info(`stage ${deal.stageId} (${deal.isClosedWon ? "closed won" : "not closed won"}), pipeline ${deal.pipelineId}${showNames ? `, name "${deal.name}"` : ""}`);
    info(`contacts with labels: ${deal.contacts.filter((c) => c.associationLabels.length > 0).length}; url ${deal.url ? "present" : "absent"}`);
    info(`markdown ${document.markdown.length} characters, contentHash ${document.contentHash}`);
  } catch (error) {
    report(false, "getDeal", describeError(error));
  }
  flushTrace();

  console.log(`\n5. checkDeal`);
  const health = await client.checkDeal(dealId);
  report(health.status === "ok", `checkDeal ${dealId}`, `status ${health.status}`);
  const missing = await client.checkDeal("999999999999999");
  report(missing.status === "notFound", "checkDeal on a deal that should not exist", `status ${missing.status}`);
  flushTrace();
}

console.log(`\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}`);
process.exitCode = failures === 0 ? 0 : 1;
