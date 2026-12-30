import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMClient } from "../../src/client";
import { TEST_PRIVATE_KEY, buildPaymentRequiredResponse } from "../helpers/testHelpers";

describe("LLMClient.chatCompletionStream timeout option", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("BLOCKRUN_API_KEY", "");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("aborts the unpaid 402 probe at options.timeout instead of client.timeout", async () => {
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, timeout: 60_000 });
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: unknown, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      }),
    );

    const promise = client
      .chatCompletionStream("openai/gpt-4o-mini", [{ role: "user", content: "hi" }], { timeout: 250 })
      .then(
        () => ({ error: undefined as unknown }),
        (error: unknown) => ({ error }),
      );

    await vi.advanceTimersByTimeAsync(250);
    const { error } = await promise;
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("aborts the paid retry request at options.timeout instead of client.timeout", async () => {
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, timeout: 60_000 });
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        call++;
        if (call === 1) {
          return new Response("{}", {
            status: 402,
            headers: { "payment-required": buildPaymentRequiredResponse() },
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      }),
    );

    const promise = client
      .chatCompletionStream("openai/gpt-4o-mini", [{ role: "user", content: "hi" }], { timeout: 250 })
      .then(
        () => ({ error: undefined as unknown }),
        (error: unknown) => ({ error }),
      );

    await vi.advanceTimersByTimeAsync(250);
    const { error } = await promise;
    expect(call).toBe(2);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("aborts a pre-auth hit at options.timeout instead of client.timeout", async () => {
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, timeout: 60_000 });
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        call++;
        if (call === 1) {
          return new Response("{}", {
            status: 402,
            headers: { "payment-required": buildPaymentRequiredResponse() },
          });
        }
        if (call === 2) {
          return new Response("data: {}\n\ndata: [DONE]\n\n", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      }),
    );

    // Warm pre-auth cache
    await client.chatCompletionStream("openai/gpt-4o-mini", [{ role: "user", content: "hi" }]);

    // Second call hits pre-auth with custom timeout
    const promise = client
      .chatCompletionStream("openai/gpt-4o-mini", [{ role: "user", content: "hi" }], { timeout: 250 })
      .then(
        () => ({ error: undefined as unknown }),
        (error: unknown) => ({ error }),
      );

    await vi.advanceTimersByTimeAsync(250);
    const { error } = await promise;
    expect(call).toBe(3);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });
});
