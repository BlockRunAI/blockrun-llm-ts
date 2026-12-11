/**
 * A gateway failure frame mid-stream throws StreamError; it is never output.
 *
 * Once a stream has sent `200 text/event-stream` the gateway can only report a
 * failure in-band: one last SSE frame, then `[DONE]`. The frames below are the
 * gateways' real shapes:
 * - SOL_FRAME is what sol's `sseError` emits since C28 (2026-11-22): an OpenAI
 *   `error` object plus the legacy `[Error: ...]` content and `model: "error"`.
 * - LEGACY_FRAME is what Base still emits: no `error` object.
 * - SETTLE_REFUSAL_FRAME is sol's chat settle-gate refusal.
 * Before this change each was yielded as an ordinary chunk.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockrunClient } from "../../src/blockrun";
import { OpenAI } from "../../src/openai-compat";
import { readSseFrames } from "../../src/sse";
import { APIError, StreamError, streamFailure } from "../../src/types";

const TEST_PRIVATE_KEY = "0x" + "11".repeat(32);
const SOL_MESSAGE = "The upstream provider failed before completing the response.";

const SOL_FRAME = {
  id: "error-1764720000000",
  object: "chat.completion.chunk",
  created: 1764720000,
  model: "error",
  error: { message: SOL_MESSAGE, type: "server_error", param: null, code: "upstream_error" },
  choices: [
    { index: 0, delta: { content: `\n\n[Error: ${SOL_MESSAGE} (code: upstream_error)]` }, finish_reason: "stop" },
  ],
};

const LEGACY_FRAME = {
  id: "error-1764720000000",
  object: "chat.completion.chunk",
  created: 1764720000,
  model: "error",
  choices: [{ index: 0, delta: { content: "\n\n[Error: stream stalled: no token for 120s]" }, finish_reason: "stop" }],
};

const SETTLE_REFUSAL_FRAME = {
  ...SOL_FRAME,
  error: {
    message: "Payment settlement failed; nothing was charged.",
    type: "payment_error",
    param: null,
    code: "settlement_failed",
  },
};

function chunk(content?: string, role?: string): Record<string, unknown> {
  const delta: Record<string, unknown> = {};
  if (role) delta.role = role;
  if (content !== undefined) delta.content = content;
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1764720000,
    model: "deepseek/deepseek-v4-flash",
    choices: [{ index: 0, delta, finish_reason: null }],
  };
}

/** Frames as the gateway writes them, ending with [DONE] like sseError does. */
function sseBody(...frames: unknown[]): string {
  return frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n";
}

function sseResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const partialThen = (frame: unknown) => sseBody(chunk(undefined, "assistant"), chunk("Hello"), chunk(" wor"), frame);

const textOf = (chunks: Array<{ choices?: Array<{ delta?: { content?: string } }> }>) =>
  chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("");

afterEach(() => vi.restoreAllMocks());

describe("streamFailure", () => {
  it("reads sol's error object", () => {
    const err = streamFailure(SOL_FRAME);
    expect(err).toBeInstanceOf(StreamError);
    expect(err).toBeInstanceOf(APIError);
    expect(err?.message).toBe(SOL_MESSAGE);
    expect([err?.code, err?.errorType, err?.statusCode]).toEqual(["upstream_error", "server_error", 200]);
  });

  it("recognises the legacy frame by model 'error'", () => {
    const err = streamFailure(LEGACY_FRAME);
    expect(err?.message).toBe("stream stalled: no token for 120s");
    expect(err?.code).toBeUndefined();
  });

  it("reads the settle refusal", () => {
    const err = streamFailure(SETTLE_REFUSAL_FRAME);
    expect([err?.code, err?.errorType]).toEqual(["settlement_failed", "payment_error"]);
  });

  it("accepts a bare string error", () => {
    expect(streamFailure({ error: "upstream exploded" })?.message).toBe("upstream exploded");
  });

  it.each([
    ["ordinary chunk", chunk("Hello")],
    ["error: null", { ...chunk("ok"), error: null }],
    ["error: ''", { ...chunk("ok"), error: "" }],
    // The literal text alone is not a marker: a model may write "[Error: x]".
    ["model writes [Error:", chunk("\n\n[Error: quoted by the model]")],
    ["null", null],
    ["array", []],
    ["string", "nope"],
  ])("%s is not a failure", (_name, frame) => {
    expect(streamFailure(frame)).toBeNull();
  });
});

describe.each([
  ["sol", SOL_FRAME],
  ["legacy", LEGACY_FRAME],
])("failure frame (%s)", (_name, frame) => {
  it("readSseFrames yields the partial answer, then throws", async () => {
    const got: Array<Record<string, unknown>> = [];
    const run = async () => {
      for await (const f of readSseFrames<Record<string, unknown>>(sseResponse(partialThen(frame)), () => new Error("no body"))) {
        got.push(f);
      }
    };
    await expect(run()).rejects.toBeInstanceOf(StreamError);
    expect(textOf(got as never)).toBe("Hello wor");
    expect(got.some((f) => f.model === "error")).toBe(false);
  });

  it("OpenAI-compatible stream yields the partial answer, then throws", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(sseResponse(partialThen(frame)));

    const stream = await client.chat.completions.create({
      model: "openai/gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    const got: Array<{ choices: Array<{ delta: { content?: string } }> }> = [];
    let thrown: unknown;
    try {
      for await (const c of stream) got.push(c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(StreamError);
    expect((thrown as StreamError).statusCode).toBe(200);
    expect(textOf(got)).toBe("Hello wor");
    expect(textOf(got)).not.toContain("[Error:");
  });

  it("BlockrunClient.stream yields the partial answer, then throws", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(sseResponse(partialThen(frame)));
    const client = new BlockrunClient({ privateKey: TEST_PRIVATE_KEY });
    const got: Array<Record<string, unknown>> = [];
    const run = async () => {
      for await (const f of client.stream<Record<string, unknown>>("/v1/chat/completions", {
        model: "nvidia/deepseek-v4-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      })) {
        got.push(f);
      }
    };
    await expect(run()).rejects.toBeInstanceOf(StreamError);
    expect(textOf(got as never)).toBe("Hello wor");
  });
});

describe("controls", () => {
  it("a stream without a failure frame is unchanged", async () => {
    const got: Array<Record<string, unknown>> = [];
    for await (const f of readSseFrames<Record<string, unknown>>(
      sseResponse(sseBody(chunk(undefined, "assistant"), chunk("Hello"), chunk(" world"))),
      () => new Error("no body")
    )) {
      got.push(f);
    }
    expect(textOf(got as never)).toBe("Hello world");
  });

  it("the OpenAI-compatible stream preserves usage from SSE frames", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    const usage = { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 };
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(
      sseResponse(sseBody(chunk("A"), { ...chunk("B"), usage: null }, { ...chunk(), choices: [], usage }))
    );

    const stream = await client.chat.completions.create({
      model: "openai/gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    const got = [];
    for await (const c of stream) got.push(c);

    expect(textOf(got)).toBe("AB");
    expect(got[0]).not.toHaveProperty("usage");
    expect(got[2]).toMatchObject({ choices: [], usage });
    expect(got[1]).toHaveProperty("usage", null);
  });

  it("the OpenAI-compatible stream preserves delta.reasoning_content", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    const reasoning = (text: string) => ({
      ...chunk(),
      choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }],
    });
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(
      sseResponse(sseBody(reasoning("think "), reasoning("more"), chunk("Answer")))
    );

    const stream = await client.chat.completions.create({
      model: "deepseek/deepseek-reasoner",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    const got = [];
    for await (const c of stream) got.push(c);

    expect(got.map((c) => c.choices[0]?.delta.reasoning_content)).toEqual([
      "think ",
      "more",
      undefined,
    ]);
    expect(got[2].choices[0].delta).not.toHaveProperty("reasoning_content");
    expect(textOf(got)).toBe("Answer");
  });

  it("the OpenAI-compatible stream still skips malformed and non-object frames", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as {
      client: { chatCompletionStream: (...args: unknown[]) => Promise<Response> };
    };
    vi.spyOn(internal.client, "chatCompletionStream").mockResolvedValue(
      sseResponse(
        `data: ${JSON.stringify(chunk("A"))}\n\ndata: {not json}\n\ndata: null\n\ndata: 7\n\ndata: ${JSON.stringify(chunk("B"))}\n\ndata: [DONE]\n\n`
      )
    );
    const stream = await client.chat.completions.create({
      model: "openai/gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    const got: Array<{ choices: Array<{ delta: { content?: string } }> }> = [];
    for await (const c of stream) got.push(c);
    expect(textOf(got)).toBe("AB");
  });
});
