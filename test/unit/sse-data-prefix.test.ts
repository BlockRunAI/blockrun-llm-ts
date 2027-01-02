import { describe, expect, it } from "vitest";
import { readSseFrames } from "../../src/sse";

function sseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("readSseFrames data: prefix handling", () => {
  it("parses valid SSE data frames with or without a space after the colon", async () => {
    const first = { id: "1", choices: [{ delta: { content: "hello" } }] };
    const second = { id: "2", choices: [{ delta: { content: " world" } }] };
    const body =
      `data:${JSON.stringify(first)}\n\n` +
      `data: ${JSON.stringify(second)}\n\n` +
      `data:[DONE]\n\n`;

    const frames: unknown[] = [];
    for await (const frame of readSseFrames(sseResponse(body), () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([first, second]);
  });

  it("stops at data:[DONE] without a trailing space", async () => {
    const first = { id: "1" };
    const afterDone = { id: "2" };
    const body =
      `data:${JSON.stringify(first)}\n\n` +
      `data:[DONE]\n\n` +
      `data:${JSON.stringify(afterDone)}\n\n`;

    const frames: unknown[] = [];
    for await (const frame of readSseFrames(sseResponse(body), () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([first]);
  });

  it("strips only a single leading space after the colon", async () => {
    const payload = { id: "1", text: "ok" };
    const body = `data:  ${JSON.stringify(payload)}\n\n`;

    const frames: unknown[] = [];
    for await (const frame of readSseFrames(sseResponse(body), () => new Error("missing"))) {
      frames.push(frame);
    }

    expect(frames).toEqual([payload]);
  });
});
