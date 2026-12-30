import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAI } from "../../src/openai-compat";

const TEST_PRIVATE_KEY = "0x" + "11".repeat(32);

function sse(...frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(frames.join("\n") + "\n"));
      controller.close();
    },
  });
  return { ok: true, status: 200, body } as unknown as Response;
}

describe("OpenAI-compatible streaming", () => {
  afterEach(() => vi.restoreAllMocks());

  it("preserves tool call deltas and finish_reason", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(
      sse(
        'data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]}}]}',
        'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":"}}]}}]}',
        'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Paris\\"}"}}]}}]}',
        'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]"
      )
    );

    const stream = await client.chat.completions.create({
      model: "openai/gpt-5.2",
      messages: [{ role: "user", content: "weather in Paris" }],
      stream: true,
    });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);

    const deltas = chunks.flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? []);
    expect(deltas).toHaveLength(3);
    expect(deltas[0]).toMatchObject({
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "get_weather" },
    });
    expect(deltas.map((delta) => delta.function?.arguments ?? "").join("")).toBe('{"city":"Paris"}');
    expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe("tool_calls");
  });

  it("preserves refusal deltas in streaming responses", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(
      sse(
        'data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","refusal":"I cannot "}}]}',
        'data: {"id":"c1","choices":[{"index":0,"delta":{"refusal":"help with that."}}]}',
        'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "data: [DONE]"
      )
    );

    const stream = await client.chat.completions.create({
      model: "openai/gpt-5.2",
      messages: [{ role: "user", content: "restricted" }],
      stream: true,
    });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);

    const refusalText = chunks.map((chunk) => chunk.choices[0]?.delta.refusal ?? "").join("");
    expect(refusalText).toBe("I cannot help with that.");
    expect(chunks.at(-1)?.choices[0]?.delta).not.toHaveProperty("refusal");
  });
});
