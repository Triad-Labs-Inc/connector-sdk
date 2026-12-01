import { createHash } from "node:crypto";
import type { ConnectorDocument } from "@triadlabs/connectors-core";
import type { HubSpotContact, HubSpotDeal } from "./types.js";

/**
 * Renders a deal as a Markdown `ConnectorDocument`. Pure and deterministic:
 * volatile metadata (modified time, URLs that depend on learned account
 * details, render time) stays out of the Markdown, so `contentHash` changes
 * only when the deal's content does.
 */
export function renderDealDocument(deal: HubSpotDeal): ConnectorDocument {
  const markdown = renderMarkdown(deal);
  const document: ConnectorDocument = {
    providerDocId: `hubspot:deal:${deal.id}`,
    name: deal.name || `Deal ${deal.id}`,
    mimeType: "text/markdown",
    modifiedAt: deal.modifiedAt,
    providerVersion: deal.modifiedAt,
    contentHash: createHash("sha256").update(markdown).digest("hex"),
    markdown,
  };
  if (deal.url) {
    document.url = deal.url;
    document.webViewLink = deal.url;
  }
  return document;
}

function renderMarkdown(deal: HubSpotDeal): string {
  const lines: string[] = [`# ${inline(deal.name) || `Deal ${inline(deal.id)}`}`, ""];

  const fields: Array<[string, string | undefined]> = [
    ["Deal ID", deal.id],
    ["Pipeline", deal.pipelineLabel],
    ["Stage", deal.stageLabel ? `${deal.stageLabel}${deal.isClosedWon ? " (closed won)" : ""}` : undefined],
    ["Amount", deal.amount === undefined ? undefined : [String(deal.amount), deal.currency].filter(Boolean).join(" ")],
    ["Close date", deal.closeDate],
  ];
  for (const [label, value] of fields) {
    const rendered = inline(value);
    if (rendered) lines.push(`- ${label}: ${rendered}`);
  }

  const description = block(deal.description);
  if (description) lines.push("", "## Description", "", description);

  lines.push("", "## Companies", "");
  if (deal.companies.length === 0) lines.push("None.");
  for (const company of deal.companies) {
    const details = [company.primary ? "primary" : undefined, inline(company.domain)].filter(Boolean).join(", ");
    lines.push(`- **${inline(company.name) || `Company ${inline(company.id)}`}**${details ? ` (${details})` : ""}`);
  }

  lines.push("", "## Contacts", "");
  if (deal.contacts.length === 0) lines.push("None.");
  for (const contact of deal.contacts) lines.push(...renderContact(contact));
  if (deal.contactsTruncated) lines.push("", `Only the first ${deal.contacts.length} associated contacts are listed.`);

  return `${lines.join("\n")}\n`;
}

function renderContact(contact: HubSpotContact): string[] {
  const name = inline([contact.firstName, contact.lastName].filter(Boolean).join(" "))
    || inline(contact.email) || `Contact ${inline(contact.id)}`;
  const title = inline(contact.jobTitle);
  const lines = [`- **${name}**${title ? ` — ${title}` : ""}`];
  const details: Array<[string, string | undefined]> = [
    ["Email", contact.email],
    ["Phone", contact.phone],
    ["Labels", contact.associationLabels.join(", ")],
  ];
  for (const [label, value] of details) {
    const rendered = inline(value);
    if (rendered) lines.push(`  - ${label}: ${rendered}`);
  }
  return lines;
}

/**
 * Single-line CRM text: collapse line breaks and runs of whitespace, then
 * escape characters that open inline markup or HTML. Underscores, pipes, and
 * hashes stay literal: on one line they cannot change the document's
 * structure, and escaping them would corrupt emails and names for text search.
 */
function inline(value: string | undefined): string {
  if (!value) return "";
  return value
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*[\]<>]/g, "\\$&");
}

/**
 * Multi-line CRM text (the description): normalize line endings, drop control
 * characters, and neutralize lines that would become headings, setext
 * underlines, or fences and so break the document's section structure.
 */
function block(value: string | undefined): string {
  if (!value) return "";
  const lines = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .map((line) => (/^\s*(#|=+\s*$|-{2,}\s*$|`{3,}|~{3,})/.test(line) ? line.replace(/^(\s*)/, "$1\\") : line));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
