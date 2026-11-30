import { ConnectorAuthError } from "@triadlabs/connectors-core";
import type { HubSpotCredentials } from "./types.js";

/**
 * The single auth seam: everything that talks to HubSpot asks this for request
 * headers. A future OAuth credential implements the same shape (and may refresh
 * tokens inside `headers`), so the transport never branches on credential type.
 */
export interface HubSpotAuthProvider {
  headers(signal?: AbortSignal): Promise<Record<string, string>>;
}

// Visible ASCII only: rejects whitespace, newlines, and anything that could
// split or corrupt the Authorization header.
const KEY_PATTERN = /^[\x21-\x7e]+$/;

export function createAuthProvider(credentials: HubSpotCredentials): HubSpotAuthProvider {
  if (typeof credentials !== "object" || credentials === null) {
    throw new ConnectorAuthError("auth must be a HubSpot credentials object");
  }
  const type = (credentials as { type?: unknown }).type;
  switch (type) {
    case "service-key": {
      const raw = (credentials as { key?: unknown }).key;
      const key = typeof raw === "string" ? raw.trim() : "";
      if (!key) throw new ConnectorAuthError("auth.key must be a non-empty HubSpot Service Key");
      if (!KEY_PATTERN.test(key)) {
        throw new ConnectorAuthError("auth.key contains characters that cannot appear in a HubSpot Service Key");
      }
      const headers = { authorization: `Bearer ${key}` };
      return { headers: async () => ({ ...headers }) };
    }
    default:
      throw new ConnectorAuthError('auth.type must be "service-key"');
  }
}
