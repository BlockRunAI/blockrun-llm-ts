import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAI } from "../../src/openai-compat";

const TEST_PRIVATE_KEY = "0x" + "11".repeat(32);

type Internal = {
  client: { chatCompletion: (...args: unknown[]) => Promise<unknown> };
};

async function createWith(message: Record<string, unknown>) {
  const client = new OpenAI({ privateKey: TEST_PRIVATE_KEY });
  vi.spyOn((client as unknown as Internal).client, "chatCompletion").mockResolvedValue({
    id: "c1",
    created: 1,
    model: "deepseek/deepseek-reasoner",
    choices: [{ index: 0, message, finish_reason: "stop" }],
  });
  const response = await client.chat.completions.create({
    model: "deepseek/deepseek-reasoner",
    messages: [{ role: "user", content: "hi" }],
  });
  return response.choices[0].message;
}

describe("OpenAI-compatible non-streaming message fields", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps reasoning_content, thinking and annotations", async () => {
    const extended = {
      reasoning_content: "because",
      thinking: "hmm",
      annotations: [
        { type: "url_citation" as const, url: "https://example.com", title: "Example" },
      ],
    };

    const message = await createWith({ role: "assistant", content: "ok", ...extended });

    expect(message).toMatchObject({ content: "ok", ...extended });
  });

  it("keeps refusal when the model refuses a request", async () => {
    const message = await createWith({
      role: "assistant",
      content: null,
      refusal: "I cannot assist with that request.",
    });

    expect(message).toMatchObject({
      content: null,
      refusal: "I cannot assist with that request.",
    });
  });

  it("leaves the fields absent when the gateway omits them", async () => {
    const message = await createWith({ role: "assistant", content: "ok" });

    expect(message).not.toHaveProperty("refusal");
    expect(message).not.toHaveProperty("reasoning_content");
    expect(message).not.toHaveProperty("thinking");
    expect(message).not.toHaveProperty("annotations");
  });
});
