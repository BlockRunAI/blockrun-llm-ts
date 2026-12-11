import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAI } from "../../src/openai-compat";

const TEST_PRIVATE_KEY = "0x" + "11".repeat(32);

type Internal = {
  client: {
    chatCompletion: (...args: unknown[]) => Promise<unknown>;
    chatCompletionStream: (...args: unknown[]) => Promise<Response>;
  };
};

const params = {
  model: "openai/gpt-5.2",
  messages: [{ role: "user" as const, content: "hi" }],
  frequency_penalty: 0.4,
  presence_penalty: -0.3,
};

describe("OpenAI-compatible frequency/presence penalties", () => {
  afterEach(() => vi.restoreAllMocks());

  it("forwards both penalties on non-streaming create()", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as Internal;
    const spy = vi.spyOn(internal.client, "chatCompletion").mockResolvedValue({
      id: "c1",
      created: 1,
      model: params.model,
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    });

    await client.chat.completions.create(params);

    expect(spy.mock.calls[0][2]).toMatchObject({ frequencyPenalty: 0.4, presencePenalty: -0.3 });
  });

  it("forwards both penalties on streaming create()", async () => {
    const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
    const internal = client as unknown as Internal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n"));
        controller.close();
      },
    });
    const spy = vi
      .spyOn(internal.client, "chatCompletionStream")
      .mockResolvedValue({ ok: true, status: 200, body } as unknown as Response);

    await client.chat.completions.create({ ...params, stream: true });

    expect(spy.mock.calls[0][2]).toMatchObject({ frequencyPenalty: 0.4, presencePenalty: -0.3 });
  });
});
