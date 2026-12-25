import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { normalizeProposal, unplacedActivityDetails } from "../domain/proposals.js";
import { loadMethodologyPack } from "../methodology/loader.js";
import type { ToolContext } from "./context.js";
import { registerProposeTools } from "./propose-tools.js";
import { registerWriteTools } from "./write-tools.js";

const REPO = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

async function connect(allowWrites = true) {
  const writer = {
    applyProposal: vi.fn().mockResolvedValue({ data: { ok: true } }),
    setActivityUsedBy: vi.fn().mockResolvedValue({ data: {} }),
  };
  const ctx = {
    pack: loadMethodologyPack(),
    config: { allowWrites },
    writer,
    writeScope: { assertWritable: () => {} },
    documents: {},
  } as unknown as ToolContext;
  const server = new McpServer({ name: "test", version: "1" });
  registerProposeTools(server, ctx);
  registerWriteTools(server, ctx);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0].text;
    return { isError: result.isError === true, text };
  };
  return { call, writer, client };
}

const TEXT = [
  "Process: Försäljning",
  "Input: Kundlead",
  "Aktivitet: Kvalificera möjlighet — ansvarig: Säljare — används: Cinode CRM",
  "Output: Kvalificerad möjlighet",
].join("\n");

describe("a write receives everything the caller meant it to", () => {
  it("does not offer apply_model_proposal when only deletes are enabled", async () => {
    const { client } = await connect(false);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("propose_model_from_text");
    expect(names).not.toContain("apply_model_proposal");
  });

  it("applies a proposal by id, with its roles and systems", async () => {
    const { call, writer } = await connect();
    const proposed = JSON.parse((await call("propose_model_from_text", { text: TEXT })).text);
    const applied = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposalId: proposed.proposalId,
    });
    expect(applied.isError).toBe(false);
    const sent = writer.applyProposal.mock.calls[0][0].proposal;
    expect(sent.activities[0].usedBy).toContain("Cinode CRM");
    expect(sent.activities[0].performers).toContain("Säljare");
  });

  it("accepts the proposer's own output typed back, secondary outputs included", async () => {
    const { call, writer } = await connect();
    const proposed = JSON.parse(
      (
        await call("propose_model_from_text", {
          text: `${TEXT}\nOutput: Mötesanteckningar`,
        })
      ).text,
    );
    expect(proposed.secondaryOutputs).toEqual(["Mötesanteckningar"]);
    const applied = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposal: proposed,
    });
    expect(applied.isError, applied.text).toBe(false);
    expect(writer.applyProposal.mock.calls[0][0].proposal.secondaryOutputs).toEqual([
      "Mötesanteckningar",
    ]);
  });

  it("keeps activities sent without a chain", () => {
    const proposal = normalizeProposal({
      modelType: "process",
      title: "Försäljning",
      activities: [
        {
          title: "Kvalificera",
          performers: [],
          controlledBy: [],
          usedBy: ["CRM"],
        },
      ],
      steps: [
        { objectType: "businessObject", title: "Lead" },
        { objectType: "activity", title: "Kvalificera" },
      ],
      methodologyNotes: [],
      namingChecks: [],
      nextSuggestedTools: [],
    });
    expect(proposal.activities?.[0]?.usedBy).toEqual(["CRM"]);
    expect(unplacedActivityDetails(proposal)).toEqual([]);
  });

  it("refuses details for an activity the proposal does not have", async () => {
    const { call, writer } = await connect();
    const applied = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposal: {
        modelType: "process",
        title: "P",
        activities: [{ title: "Annan", usedBy: ["CRM"] }],
        steps: [{ objectType: "activity", title: "Kvalificera" }],
      },
    });
    expect(applied.isError).toBe(true);
    expect(applied.text).toMatch(/^Nothing was written to 2c8\. .*"Annan"/);
    expect(writer.applyProposal).not.toHaveBeenCalled();
  });

  it("refuses unknown arguments instead of dropping them", async () => {
    const { call, writer } = await connect();
    const unknown = await call("set_activity_used_by", {
      repositoryId: REPO,
      modelId: ID,
      activityVertexId: ID,
      languageId: ID,
      usedByTitle: "Cinode CRM",
      symbolTitle: "Cinode CRM",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("symbolTitle");
    const nested = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposal: {
        modelType: "process",
        title: "P",
        steps: [{ title: "A", system: "CRM" }],
      },
    });
    expect(nested.isError).toBe(true);
    expect(writer.setActivityUsedBy).not.toHaveBeenCalled();
    expect(writer.applyProposal).not.toHaveBeenCalled();
  });

  it("links by title alone and refuses a link_document that would do nothing", async () => {
    const { call, writer } = await connect();
    const byTitle = await call("set_activity_used_by", {
      repositoryId: REPO,
      modelId: ID,
      activityVertexId: ID,
      languageId: ID,
      usedByTitle: "Cinode CRM",
    });
    expect(byTitle.isError, byTitle.text).toBe(false);
    expect(writer.setActivityUsedBy).toHaveBeenCalled();
    const nothing = await call("link_document", {
      repositoryId: REPO,
      symbolId: ID,
    });
    expect(nothing.isError).toBe(true);
    expect(nothing.text).toMatch(/^Nothing was written to 2c8\./);
  });
});

it("accepts document contents under either name and refuses a bare location", async () => {
  const { call, client } = await connect();
  try {
    for (const args of [{ text: TEXT }, { documentText: TEXT }]) {
      const result = await call("propose_model_from_document", args);
      expect(JSON.parse(result.text).proposalId).toBeTruthy();
    }
    for (const path of ["/tmp/p.pdf", "~/file", "https://example.org/a", "file:///tmp/x"]) {
      const result = await call("propose_model_from_document", { text: path });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("document contents");
    }
  } finally {
    await client.close();
  }
});

describe("correcting a proposal", () => {
  it("renames what is wrong and keeps the rest of the proposal", async () => {
    const { call, writer } = await connect();
    const proposed = JSON.parse((await call("propose_model_from_text", { text: TEXT })).text);
    const [first] = proposed.activities;
    const applied = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposalId: proposed.proposalId,
      renames: {
        [first.activityTitle ?? first.title]: "Kontrollera kundens behov",
      },
    });
    expect(applied.isError).toBe(false);
    const sent = JSON.stringify(writer.applyProposal.mock.calls[0]?.[0].proposal);
    expect(sent).toContain("Kontrollera kundens behov");
    expect(sent).toContain("Cinode CRM");
  });

  it("says which name the proposal does not have, and writes nothing", async () => {
    const { call, writer } = await connect();
    const proposed = JSON.parse((await call("propose_model_from_text", { text: TEXT })).text);
    const applied = await call("apply_model_proposal", {
      repositoryId: REPO,
      languageId: ID,
      proposalId: proposed.proposalId,
      renames: { "Finns inte": "Ny titel" },
    });
    expect(applied.isError).toBe(true);
    expect(applied.text).toContain("Finns inte");
    expect(writer.applyProposal).not.toHaveBeenCalled();
  });
});
