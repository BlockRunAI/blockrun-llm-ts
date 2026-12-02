// VideoClient and BlockrunClient replay the submit's PAYMENT-SIGNATURE on every
// poll of the 202's poll_url (and VideoClient can re-sign on a poll's 402). A
// poll_url on another host would receive that authorization, so only URLs on
// the API's own origin are followed; anything else is refused before any
// request. SolanaLLMClient already refused one (resolvePollUrl).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError, BlockrunClient, VideoClient } from "../../src/index";
import { buildPaymentRequiredResponse, TEST_PRIVATE_KEY } from "../helpers/testHelpers";

type Sent = { url: string; signature: string | null };

/** 402 → 202 naming `pollUrl`; every poll completes. */
function gateway(pollUrl: string): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
    sent.push({ url: String(url), signature });
    if (init?.method === "POST") {
      return signature
        ? Response.json({ id: "j", status: "queued", poll_url: pollUrl }, { status: 202 })
        : new Response("{}", { status: 402, headers: { "payment-required": buildPaymentRequiredResponse() } });
    }
    return Response.json({ id: "j", status: "completed", data: [{ url: "https://x/v.mp4" }] });
  }));
  return sent;
}

const clients: Array<[string, () => Promise<unknown>]> = [
  ["VideoClient.generate", () => new VideoClient({ privateKey: TEST_PRIVATE_KEY }).generate("a wave")],
  ["BlockrunClient.poll", () => new BlockrunClient({ privateKey: TEST_PRIVATE_KEY }).poll("/v1/videos/generations", { prompt: "x" })],
];

async function settle(call: () => Promise<unknown>) {
  const settled = call().then((value) => ({ value, error: undefined as unknown }), (error: unknown) => ({ value: undefined, error }));
  await vi.advanceTimersByTimeAsync(60_000);
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("BLOCKRUN_API_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(clients)("%s follows a poll_url only on the API origin", (_label, call) => {
  it.each([
    ["another host", "https://evil.example/api/v1/videos/generations/j"],
    ["another scheme", "http://blockrun.ai/api/v1/videos/generations/j"],
    ["another port", "https://blockrun.ai:8443/api/v1/videos/generations/j"],
    ["a userinfo host swap", "https://blockrun.ai@evil.example/api/v1/videos/generations/j"],
    ["a relative path that reparses as another host", "@evil.example/api/v1/videos/generations/j"],
  ])("refuses %s before any poll is sent", async (_what, pollUrl) => {
    const sent = gateway(pollUrl);
    const { error } = await settle(call);
    expect(error).toBeInstanceOf(APIError);
    expect((error as Error).message).toMatch(/poll_url is not on the gateway origin/);
    // The unpaid challenge and the paid submit; no GET to anywhere.
    expect(sent.map((s) => s.url)).toEqual([
      expect.stringMatching(/^https:\/\/blockrun\.ai\/api\//),
      expect.stringMatching(/^https:\/\/blockrun\.ai\/api\//),
    ]);
  });

  it.each([
    ["a relative /api path", "/api/v1/videos/generations/j"],
    ["an absolute URL on the API origin", "https://blockrun.ai/api/v1/videos/generations/j"],
  ])("control: follows %s", async (_what, pollUrl) => {
    const sent = gateway(pollUrl);
    const { error } = await settle(call);
    expect(error).toBeUndefined();
    const polls = sent.filter((s) => !s.url.endsWith("/generations"));
    expect(polls.length).toBeGreaterThan(0);
    for (const p of polls) expect(p.url).toBe("https://blockrun.ai/api/v1/videos/generations/j");
  });
});
