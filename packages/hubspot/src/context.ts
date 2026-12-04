import { ConnectorScopeError } from "@triadlabs/connectors-core";
import type { AccountLookup } from "./account.js";
import { createRecordUrlBuilder, text, type CrmRecord, type RecordUrlBuilder } from "./mapping.js";
import type { PipelineCache } from "./pipelines.js";
import type { Transport } from "./transport.js";

/** Everything a client operation needs; one instance per client. */
export interface ClientContext {
  transport: Transport;
  pipelines: PipelineCache;
  account: AccountLookup;
}

/**
 * Returns a URL builder for these records. The account lookup (at most one
 * extra call per client, never throwing) is only consulted when some record
 * lacks its own `url`.
 */
export async function urlBuilderFor(
  context: ClientContext,
  records: Iterable<CrmRecord>,
  signal: AbortSignal | undefined,
): Promise<RecordUrlBuilder> {
  const ownUrls = createRecordUrlBuilder(undefined);
  for (const record of records) {
    if (!ownUrls("deals", record)) return createRecordUrlBuilder(await context.account.get(signal));
  }
  return ownUrls;
}

const RECORD_ID = /^\d+$/;

/** Deal IDs are numeric; this also keeps them safe to place in a URL path. */
export function requireDealId(dealId: unknown): string {
  if (typeof dealId !== "string" || !RECORD_ID.test(dealId)) {
    throw new ConnectorScopeError("dealId must be a numeric HubSpot deal ID");
  }
  return dealId;
}

/** Company IDs are numeric, like deal IDs. */
export function requireCompanyId(companyId: unknown): string {
  if (typeof companyId !== "string" || !RECORD_ID.test(companyId)) {
    throw new ConnectorScopeError("companyId must be a numeric HubSpot company ID");
  }
  return companyId;
}

export function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ConnectorScopeError(`${name} must be a string`);
  return text(value);
}
