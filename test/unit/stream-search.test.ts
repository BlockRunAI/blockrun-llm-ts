import { describe, it, expect, vi, afterEach } from "vitest";
import { LLMClient } from "../../src/client";
import { TEST_PRIVATE_KEY } from "../helpers/testHelpers";

// Live Search is documented on ChatCompletionOptions and chatCompletion already
// writes it. chatCompletionStream used to drop it, so a streaming call left
// without search_parameters, and a blockrun/* alias never told the router.

const MESSAGES = [{ role: "user" as const, content: "Name the capital of France. One word." }];

afterEach(() => vi.restoreAllMocks());

function streamClient() {
  const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY });
  const fetchSpy = vi
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .spyOn(client as any, "fetchWithTimeout")
    .mockResolvedValue(new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }));
  const bodyAt = (index: number) =>
    JSON.parse(String((fetchSpy.mock.calls[index][1] as RequestInit).body)) as Record<string, unknown>;
  return { client, bodyAt };
}

/** Same synthetic catalog the search-routing tests use: eco does not rank xai/*. */
function stubPricing(client: LLMClient) {
  vi.spyOn(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client as any,
    "getModelPricing",
  ).mockResolvedValue(
    new Map([
      ["google/gemini-3.5-flash", { inputPrice: 0.5, outputPrice: 3 }],
      ["anthropic/claude-sonnet-5", { inputPrice: 3, outputPrice: 15 }],
      ["xai/grok-4.3", { inputPrice: 1.25, outputPrice: 2.5 }],
      ["xai/grok-4.5", { inputPrice: 2, outputPrice: 6 }],
    ]),
  );
}

describe("chatCompletionStream forwards Live Search", () => {
  it("sends snake_case search_parameters for a pinned model, and { mode: on } for the shortcut", async () => {
    const { client, bodyAt } = streamClient();
    await client.chatCompletionStream("xai/grok-4.3", MESSAGES, {
      searchParameters: {
        mode: "on",
        sources: [{ type: "x", includedXHandles: ["openai"] }],
        fromDate: "2026-10-04",
      },
    });
    expect(bodyAt(0).model).toBe("xai/grok-4.3");
    expect(bodyAt(0).stream).toBe(true);
    expect(bodyAt(0).search_parameters).toEqual({
      mode: "on",
      sources: [{ type: "x", included_x_handles: ["openai"] }],
      from_date: "2026-10-04",
    });

    await client.chatCompletionStream("xai/grok-4.3", MESSAGES, { search: true });
    expect(bodyAt(1).search_parameters).toEqual({ mode: "on" });

    await client.chatCompletionStream("xai/grok-4.3", MESSAGES);
    expect("search_parameters" in bodyAt(2)).toBe(false);
  });

  it("routes a blockrun/* alias that asks for search onto xai/* and still sends search_parameters", async () => {
    const { client, bodyAt } = streamClient();
    stubPricing(client);
    await client.chatCompletionStream("blockrun/eco", MESSAGES, { maxTokens: 50 });
    await client.chatCompletionStream("blockrun/eco", MESSAGES, { maxTokens: 50, search: true });
    const plain = bodyAt(0);
    const searched = bodyAt(1);
    expect(String(plain.model).startsWith("xai/")).toBe(false);
    expect(searched.model).toBe("xai/grok-4.3");
    expect(searched.search_parameters).toEqual({ mode: "on" });
    expect(searched.stream).toBe(true);
  });

  it("sends mode off without pulling the alias onto xai/* (searchParameters wins over search: true)", async () => {
    const { client, bodyAt } = streamClient();
    stubPricing(client);
    await client.chatCompletionStream("blockrun/eco", MESSAGES, { maxTokens: 50 });
    await client.chatCompletionStream("blockrun/eco", MESSAGES, {
      maxTokens: 50,
      search: true,
      searchParameters: { mode: "off" },
    });
    const plain = bodyAt(0);
    const off = bodyAt(1);
    expect(off.search_parameters).toEqual({ mode: "off" });
    expect(off.model).toBe(plain.model);
    expect(String(off.model).startsWith("xai/")).toBe(false);
  });
});
