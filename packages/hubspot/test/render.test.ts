import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderDealDocument, type HubSpotDeal } from "../src/index.js";

function deal(overrides: Partial<HubSpotDeal> = {}): HubSpotDeal {
  return {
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
    description: "Three-year renewal.\r\nIncludes onboarding.",
    companies: [
      { id: "9002", name: "Acme Holdings", primary: false },
      { id: "9001", name: "Acme Corp", domain: "acme.example", primary: true },
    ],
    company: { id: "9001", name: "Acme Corp", domain: "acme.example", primary: true },
    contacts: [
      { id: "501", firstName: "Ada", lastName: "Lovelace", jobTitle: "CTO", email: "ada@acme.example", phone: "+1 555 0100", associationLabels: ["Decision maker", "Champion"] },
      { id: "502", email: "bob@acme.example", associationLabels: [] },
    ],
    contactsTruncated: false,
    ...overrides,
  };
}

describe("renderDealDocument", () => {
  it("renders deterministic Markdown and document metadata", () => {
    const document = renderDealDocument(deal());
    expect(document.markdown).toBe(
      [
        "# Acme renewal 2026",
        "",
        "- Deal ID: 1001",
        "- Pipeline: Sales Pipeline",
        "- Stage: Closed Won (closed won)",
        "- Amount: 12500.5 USD",
        "- Close date: 2026-10-15T00:00:00Z",
        "",
        "## Description",
        "",
        "Three-year renewal.",
        "Includes onboarding.",
        "",
        "## Companies",
        "",
        "- **Acme Holdings**",
        "- **Acme Corp** (primary, acme.example)",
        "",
        "## Contacts",
        "",
        "- **Ada Lovelace** — CTO",
        "  - Email: ada@acme.example",
        "  - Phone: +1 555 0100",
        "  - Labels: Decision maker, Champion",
        "- **bob@acme.example**",
        "  - Email: bob@acme.example",
        "",
      ].join("\n"),
    );
    expect(document).toEqual({
      providerDocId: "hubspot:deal:1001",
      name: "Acme renewal 2026",
      mimeType: "text/markdown",
      url: "https://app.hubspot.com/contacts/123456/record/0-3/1001",
      webViewLink: "https://app.hubspot.com/contacts/123456/record/0-3/1001",
      modifiedAt: "2026-11-01T09:30:00Z",
      providerVersion: "2026-11-01T09:30:00Z",
      contentHash: createHash("sha256").update(document.markdown).digest("hex"),
      markdown: document.markdown,
    });
    expect(document.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps volatile metadata out of the Markdown so the hash only follows content", () => {
    const original = renderDealDocument(deal());
    const touched = renderDealDocument(deal({ modifiedAt: "2026-11-30T00:00:00Z" }));
    const withoutUrl = renderDealDocument(deal({ url: undefined }));
    expect(touched.contentHash).toBe(original.contentHash);
    expect(touched.providerVersion).toBe("2026-11-30T00:00:00Z");
    expect(withoutUrl.contentHash).toBe(original.contentHash);
    expect(withoutUrl).not.toHaveProperty("url");
    expect(withoutUrl).not.toHaveProperty("webViewLink");
    expect(original.markdown).not.toContain("2026-11-01T09:30:00Z");
  });

  it("changes the hash when a contact changes", () => {
    const original = renderDealDocument(deal());
    const base = deal();
    const changed = renderDealDocument({ ...base, contacts: [{ ...base.contacts[0]!, jobTitle: "CEO" }, base.contacts[1]!] });
    expect(changed.contentHash).not.toBe(original.contentHash);
    expect(changed.markdown).toContain("**Ada Lovelace** — CEO");
  });

  it("neutralises CRM text that would break the Markdown structure", () => {
    const { markdown } = renderDealDocument(deal({
      name: "# Big\ndeal *now*",
      description: "# Not a heading\nline\n===\n```\ncode\n\n\n\nend",
      companies: [{ id: "9", name: "A | B [x](y)", domain: "a.example\n## injected", primary: false }],
      contacts: [{ id: "7", firstName: "Eve\n#", lastName: "<b>", associationLabels: ["a\nb"] }],
    }));
    const lines = markdown.split("\n");
    expect(lines.filter((line) => /^#{1,6} /.test(line))).toEqual(["# # Big deal \\*now\\*", "## Description", "## Companies", "## Contacts"]);
    expect(markdown).toContain("\\# Not a heading\nline\n\\===\n\\```\ncode\n\nend");
    expect(markdown).toContain("- **A | B \\[x\\](y)** (a.example ## injected)");
    expect(markdown).toContain("- **Eve # \\<b\\>**");
    expect(markdown).toContain("  - Labels: a b");
  });

  it("keeps emails and names with underscores literal", () => {
    const { markdown } = renderDealDocument(deal({
      contacts: [{ id: "7", firstName: "Mary_Ann", email: "mary_ann@big_co.example", associationLabels: [] }],
    }));
    expect(markdown).toContain("- **Mary_Ann**");
    expect(markdown).toContain("  - Email: mary_ann@big_co.example");
  });

  it("handles empty sections, unnamed records, and truncation", () => {
    const document = renderDealDocument(deal({
      name: "",
      amount: undefined,
      currency: undefined,
      closeDate: undefined,
      description: undefined,
      companies: [],
      company: undefined,
      contacts: [{ id: "42", associationLabels: [] }],
      contactsTruncated: true,
    }));
    expect(document.name).toBe("Deal 1001");
    expect(document.markdown).toBe(
      [
        "# Deal 1001",
        "",
        "- Deal ID: 1001",
        "- Pipeline: Sales Pipeline",
        "- Stage: Closed Won (closed won)",
        "",
        "## Companies",
        "",
        "None.",
        "",
        "## Contacts",
        "",
        "- **Contact 42**",
        "",
        "Only the first 1 associated contacts are listed.",
        "",
      ].join("\n"),
    );
  });
});
