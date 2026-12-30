import { describe, expect, it } from "vitest";
import { readSseFrames } from "../../src/sse";
import { readReceiptEvent } from "../../src/stream-receipt";
import { StreamError } from "../../src/types";

function sseResponse(body: string | Uint8Array[]): Response {
  if (typeof body === "string") {
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of body) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function streamFrom(body: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(body);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

describe("readSseFrames EOF flush", () => {
  it("yields the final data frame when the stream ends without a trailing newline", async () => {
    const first = { id: "1", choices: [{ delta: { content: "hello" } }] };
    const last = { id: "2", choices: [{ delta: { content: " world" } }] };
    const res = sseResponse(`data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(last)}`);

    const frames: unknown[] = [];
    for await (const frame of readSseFrames(res, () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([first, last]);
  });

  it("throws StreamError when a failure frame arrives at EOF without a trailing newline", async () => {
    const failureFrame = {
      id: "err-1",
      model: "error",
      error: { message: "upstream failed", type: "server_error", param: null, code: "upstream_error" },
      choices: [{ index: 0, delta: { content: "[Error: upstream failed]" }, finish_reason: "stop" }],
    };
    const res = sseResponse(`data: ${JSON.stringify(failureFrame)}`);

    const consume = async () => {
      for await (const _ of readSseFrames(res, () => new Error("missing"))) {
        // should throw
      }
    };

    await expect(consume()).rejects.toThrow(StreamError);
  });

  it("flushes trailing multi-byte UTF-8 sequences split across chunks at EOF", async () => {
    const payload = `data: ${JSON.stringify({ text: "café 🚀" })}`;
    const bytes = new TextEncoder().encode(payload);
    const splitAt = bytes.length - 4; // split inside the 4-byte emoji
    const res = sseResponse([bytes.slice(0, splitAt), bytes.slice(splitAt)]);

    const frames: Array<{ text: string }> = [];
    for await (const frame of readSseFrames<{ text: string }>(res, () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([{ text: "café 🚀" }]);
  });

  it("skips a malformed final line without throwing", async () => {
    const first = { id: "1" };
    const res = sseResponse(`data: ${JSON.stringify(first)}\n\ndata: {truncated`);

    const frames: unknown[] = [];
    for await (const frame of readSseFrames(res, () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([first]);
  });
});

describe("readReceiptEvent EOF flush", () => {
  it("parses a trailing payment-response event when the stream ends without a blank line", async () => {
    const body =
      `data: {"id":"1"}\n\n` +
      `event: payment-response\n` +
      `data: {"type":"payment_response","status":"charged","payment_response":"abc123"}`;

    const receipt = await readReceiptEvent(streamFrom(body));
    expect(receipt).toEqual({ status: "charged", paymentResponse: "abc123" });
  });

  it("returns undefined when the stream ends without a receipt event", async () => {
    const receipt = await readReceiptEvent(streamFrom(`data: {"id":"1"}`));
    expect(receipt).toBeUndefined();
  });
});
