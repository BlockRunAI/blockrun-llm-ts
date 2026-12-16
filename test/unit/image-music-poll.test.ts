import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError, ImageClient, MusicClient } from "../../src/index";
import { buildPaymentRequiredResponse, TEST_PRIVATE_KEY } from "../helpers/testHelpers";

type Sent = { url: string; method: string; signature: string | null };

async function settle<T>(call: () => Promise<T>) {
  const settled = call().then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );
  await vi.advanceTimersByTimeAsync(30_000);
  return settled;
}

describe("ImageClient & MusicClient async poll_url handling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("BLOCKRUN_API_KEY", "");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("ImageClient refuses a cross-origin poll_url before sending any poll payment header", async () => {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
        sent.push({ url: String(url), method: init?.method ?? "GET", signature });
        if (init?.method === "POST") {
          return signature
            ? Response.json(
                { id: "img_1", status: "queued", poll_url: "https://evil.example/api/v1/images/generations/img_1" },
                { status: 202 },
              )
            : new Response("{}", {
                status: 402,
                headers: { "payment-required": buildPaymentRequiredResponse() },
              });
        }
        return Response.json({ created: 1, data: [{ url: "https://x/img.png" }] });
      }),
    );

    const client = new ImageClient({ privateKey: TEST_PRIVATE_KEY });
    const { error } = await settle(() => client.generate("a cat"));
    expect(error).toBeInstanceOf(APIError);
    expect((error as Error).message).toMatch(/poll_url is not on the gateway origin/);
    expect(sent.every((s) => s.method === "POST")).toBe(true);
  });

  it("MusicClient refuses a cross-origin poll_url before sending any poll payment header", async () => {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
        sent.push({ url: String(url), method: init?.method ?? "GET", signature });
        if (init?.method === "POST") {
          return signature
            ? Response.json(
                { id: "mus_1", status: "queued", poll_url: "https://evil.example/api/v1/audio/generations/mus_1" },
                { status: 202 },
              )
            : new Response("{}", {
                status: 402,
                headers: { "payment-required": buildPaymentRequiredResponse() },
              });
        }
        return Response.json({ created: 1, data: [{ url: "https://x/track.mp3" }] });
      }),
    );

    const client = new MusicClient({ privateKey: TEST_PRIVATE_KEY });
    const { error } = await settle(() => client.generate("lo-fi beats"));
    expect(error).toBeInstanceOf(APIError);
    expect((error as Error).message).toMatch(/poll_url is not on the gateway origin/);
    expect(sent.every((s) => s.method === "POST")).toBe(true);
  });

  it("ImageClient follows a same-origin absolute poll_url without duplicating apiUrl", async () => {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
        sent.push({ url: String(url), method: init?.method ?? "GET", signature });
        if (init?.method === "POST") {
          return signature
            ? Response.json(
                { id: "img_2", status: "queued", poll_url: "https://blockrun.ai/api/v1/images/generations/img_2" },
                { status: 202 },
              )
            : new Response("{}", {
                status: 402,
                headers: { "payment-required": buildPaymentRequiredResponse() },
              });
        }
        return Response.json({ created: 1, data: [{ url: "https://x/img.png" }] });
      }),
    );

    const client = new ImageClient({ privateKey: TEST_PRIVATE_KEY });
    const { value, error } = await settle(() => client.generate("a cat"));
    expect(error).toBeUndefined();
    expect(value?.data[0].url).toBe("https://x/img.png");
    const polls = sent.filter((s) => s.method === "GET");
    expect(polls.length).toBe(1);
    expect(polls[0].url).toBe("https://blockrun.ai/api/v1/images/generations/img_2");
  });

  it("MusicClient follows a same-origin absolute poll_url without duplicating apiUrl", async () => {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
        sent.push({ url: String(url), method: init?.method ?? "GET", signature });
        if (init?.method === "POST") {
          return signature
            ? Response.json(
                { id: "mus_2", status: "queued", poll_url: "https://blockrun.ai/api/v1/audio/generations/mus_2" },
                { status: 202 },
              )
            : new Response("{}", {
                status: 402,
                headers: { "payment-required": buildPaymentRequiredResponse() },
              });
        }
        return Response.json({ created: 1, data: [{ url: "https://x/track.mp3" }] });
      }),
    );

    const client = new MusicClient({ privateKey: TEST_PRIVATE_KEY });
    const { value, error } = await settle(() => client.generate("lo-fi beats"));
    expect(error).toBeUndefined();
    expect(value?.data[0].url).toBe("https://x/track.mp3");
    const polls = sent.filter((s) => s.method === "GET");
    expect(polls.length).toBe(1);
    expect(polls[0].url).toBe("https://blockrun.ai/api/v1/audio/generations/mus_2");
  });

  it("ImageClient keeps polling through transient 502/503/504 and network errors", async () => {
    let pollAttempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
        if (init?.method === "POST") {
          return signature
            ? Response.json(
                { id: "img_3", status: "queued", poll_url: "/api/v1/images/generations/img_3" },
                { status: 202 },
              )
            : new Response("{}", {
                status: 402,
                headers: { "payment-required": buildPaymentRequiredResponse() },
              });
        }
        pollAttempt++;
        if (pollAttempt === 1) throw new TypeError("fetch failed");
        if (pollAttempt === 2) return new Response("bad gateway", { status: 502 });
        if (pollAttempt === 3) return new Response("gateway timeout", { status: 504 });
        return Response.json({ created: 1, data: [{ url: "https://x/img3.png" }] });
      }),
    );

    const client = new ImageClient({ privateKey: TEST_PRIVATE_KEY });
    const { value, error } = await settle(() => client.generate("a cat"));
    expect(error).toBeUndefined();
    expect(pollAttempt).toBe(4);
    expect(value?.data[0].url).toBe("https://x/img3.png");
  });
});
