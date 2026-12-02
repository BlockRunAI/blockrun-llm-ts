// followSolanaJob signs real USDC transfers on some polls: once for a finished
// video, and on every poll in the legacy x-payment fallback. These pin the
// bounds on that:
//   - Retry-After never shortens the wait below the loop's interval (a
//     `Retry-After: 0` used to spin the loop, signing on every turn in fallback);
//   - every payment a poll signs is for the submit's amount and payee;
//   - one job signs at most MAX_SIGNED_POLLS_PER_JOB (8) payments on its polls,
//     spread across the budget, with the free proof retried between them;
//   - a paid 503/504 spends a refusal only for a finished video's payment
//     (proof mode); in the fallback the signature cap bounds it instead;
//   - proofs are dated on the gateway's clock (its Date header).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPairSync } from "crypto";
import bs58 from "bs58";

const { publicKey: pub, privateKey: priv } = generateKeyPairSync("ed25519");
const PUB = Buffer.from((pub.export({ format: "jwk" }) as { x: string }).x, "base64url");
const SEED = Buffer.from((priv.export({ format: "jwk" }) as { d: string }).d, "base64url");
const SOL_KEY = bs58.encode(new Uint8Array(Buffer.concat([SEED, PUB])));
const WALLET = bs58.encode(PUB);
const OTHER_PAYEE = "So11111111111111111111111111111111111111112";

vi.mock("../../src/solana-wallet.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/solana-wallet.js")>();
  return { ...actual, solanaPublicKey: vi.fn(async () => WALLET) };
});

/** Every payment the client signed, with the terms it signed for. */
const signed: Array<{ amount: string; payTo: string }> = [];
vi.mock("../../src/x402.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/x402.js")>();
  return {
    ...actual,
    createSolanaPaymentPayload: vi.fn(async (_key: unknown, _from: unknown, payTo: string, amount: string) => {
      signed.push({ amount, payTo });
      return `signed-tx-${signed.length}`;
    }),
  };
});

const { SolanaLLMClient } = await import("../../src/solana-client.js");
const { APIError, PaymentError, retryDisposition } = await import("../../src/types.js");

const NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const challenge = (amount = "40000", payTo = WALLET) => ({
  x402Version: 2,
  accepts: [{
    scheme: "exact",
    network: NETWORK,
    maxAmountRequired: amount,
    payTo,
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    maxTimeoutSeconds: 300,
    resource: { url: "https://sol.blockrun.ai/api/v1/videos/generations" },
    extra: { feePayer: WALLET },
  }],
});

function res(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

type Call = { method: string; url: string; headers: Record<string, string> };
const has = (c: Call, name: string) => Object.keys(c.headers).some((k) => k.toLowerCase() === name.toLowerCase());
const hasProof = (c: Call) => has(c, "x-poll-signature");
const hasPayment = (c: Call) => has(c, "PAYMENT-SIGNATURE");

function stubFetch(handler: (call: Call, calls: Call[]) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: String(url), headers: { ...(init?.headers as Record<string, string>) } };
    calls.push(call);
    return handler(call, calls);
  }));
  return calls;
}

type Terms = { amount: string; payTo: string };
type Follow = (
  submit: Record<string, unknown>, budgetMs: number, kind: "video" | "audio" | "image", intervalMs?: number,
  submitted?: { terms?: Terms; headers?: Headers }
) => Promise<Record<string, unknown>>;
const follow = (client: InstanceType<typeof SolanaLLMClient>): Follow =>
  (client as unknown as { followSolanaJob: Follow }).followSolanaJob.bind(client);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  signed.length = 0;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  warn.mockRestore();
});

describe("Retry-After is floored at the poll interval", () => {
  it("a pending proof poll's Retry-After: 0 does not spin the loop", async () => {
    const calls = stubFetch(() => res(202, { status: "in_progress" }, { "retry-after": "0" }));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "v", poll_url: "/api/v1/videos/generations/v" }, 400, "video", 50)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIError);
    expect((err as InstanceType<typeof APIError>).statusCode).toBe(504);
    // ~8 polls in 400ms at a 50ms interval; a spinning loop makes thousands.
    expect(calls.length).toBeLessThanOrEqual(10);
  });

  it("a signed fallback poll's Retry-After: 0 does not spin the loop (or sign on every turn)", async () => {
    const calls = stubFetch((call) => {
      if (hasProof(call)) return res(402, { error: "Payment Required" });
      if (!hasPayment(call)) return res(402, challenge());
      return res(202, { status: "in_progress" }, { "retry-after": "0" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 450, "image", 100)
      .catch((e: unknown) => e);
    // Polls at ~0, 100, 200, 300, 400ms: five signatures, then the budget ends.
    expect(err).toBeInstanceOf(APIError);
    expect((err as InstanceType<typeof APIError>).statusCode).toBe(504);
    expect(signed.length).toBeLessThanOrEqual(6);
    expect(calls.filter(hasPayment).length).toBe(signed.length);
  });

  it("a paid 402's Retry-After: 0 waits the interval before the next poll", async () => {
    let paid = 0;
    stubFetch((call) => {
      if (hasPayment(call)) {
        paid++;
        return res(402, { error: "Payment settlement in progress" }, { "retry-after": "0" });
      }
      return res(402, { ...challenge(), status: "completed" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const started = Date.now();
    await follow(client)({ id: "v", poll_url: "/api/v1/videos/generations/v" }, 10_000, "video", 60)
      .catch(() => undefined);
    // Four refusals end the job; three of them are followed by a full interval.
    expect(paid).toBe(4);
    expect(Date.now() - started).toBeGreaterThanOrEqual(3 * 60 - 5);
  });
});

describe("every payment a poll signs matches the submit's terms", () => {
  it.each([
    ["a different amount", challenge("80000")],
    ["a different payee", challenge("40000", OTHER_PAYEE)],
  ])("video: a completion challenge asking for %s is refused, nothing signed", async (_label, asked) => {
    const calls = stubFetch(() => res(402, { ...asked, status: "completed" }));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)(
      { id: "v", poll_url: "/api/v1/videos/generations/v" }, 10_000, "video", 1, { terms: { amount: "40000", payTo: WALLET } }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(/submitted for 40000/);
    expect((err as Error).message).toMatch(/Resume the job by polling/);
    expect(retryDisposition(err)).toBe("paid-or-in-doubt");
    expect(signed).toHaveLength(0);
    expect(calls.filter(hasPayment)).toHaveLength(0);
  });

  it("video(): the submit's quote is what the completion payment is held to", async () => {
    vi.useFakeTimers();
    stubFetch((call) => {
      if (call.method === "POST") {
        return hasPayment(call)
          ? res(202, { id: "v1", status: "queued", poll_url: "/api/v1/videos/generations/v1" })
          : res(402, challenge("40000"));
      }
      // the finished job asks for twice what was quoted at submit
      return res(402, { ...challenge("80000"), status: "completed" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const pending = client.video("a red apple", { duration_seconds: 5 }).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await pending;
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(/80000/);
    expect(signed).toEqual([{ amount: "40000", payTo: WALLET }]); // the submit only
  });

  it("image fallback: a later poll challenge that changes the terms is refused", async () => {
    let unpaid = 0;
    stubFetch((call) => {
      if (hasProof(call)) return res(402, { error: "Payment Required" });
      if (!hasPayment(call)) return res(402, ++unpaid === 1 ? challenge("40000") : challenge("90000"));
      return res(202, { status: "in_progress" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 10_000, "image", 1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(/The submit was already paid/);
    expect(signed).toEqual([{ amount: "40000", payTo: WALLET }]);
  });

  it("control: matching terms are signed and delivered", async () => {
    stubFetch((call) => (hasPayment(call)
      ? res(200, { status: "completed", data: [{ url: "u" }], payment: { status: "settled" } })
      : res(402, { ...challenge("40000"), status: "completed" })));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)(
      { id: "v", poll_url: "/api/v1/videos/generations/v" }, 10_000, "video", 1, { terms: { amount: "40000", payTo: WALLET } }
    );
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(1);
  });
});

describe("fallback payments are capped and spread across the budget", () => {
  /** A gateway that refuses every proof and keeps an image job pending. */
  function neverFinishes(): { calls: Call[]; paidAt: number[] } {
    const paidAt: number[] = [];
    const calls = stubFetch((call) => {
      if (hasProof(call)) return res(402, { error: "Payment Required" });
      if (!hasPayment(call)) return res(402, challenge());
      paidAt.push(Date.now());
      return res(202, { status: "in_progress" });
    });
    return { calls, paidAt };
  }

  it("signs at most 8, at least budget/8 apart, retries the free proof between them, then fails at the deadline with resume steps", async () => {
    const { calls, paidAt } = neverFinishes();
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "img_1", poll_url: "/api/v1/images/generations/img_1" }, 1_600, "image", 20)
      .catch((e: unknown) => e);

    expect(signed.length).toBeLessThanOrEqual(8);
    expect(signed.length).toBeGreaterThanOrEqual(6);
    expect(calls.filter(hasPayment)).toHaveLength(signed.length);
    // 1600ms / 8 = 200ms between paid polls, not all of them in the first instant
    for (let i = 1; i < paidAt.length; i++) expect(paidAt[i] - paidAt[i - 1]).toBeGreaterThanOrEqual(190);
    // the free proof is retried between paid polls
    expect(calls.filter(hasProof).length).toBeGreaterThan(signed.length);

    expect(err).toBeInstanceOf(APIError);
    expect((err as InstanceType<typeof APIError>).statusCode).toBe(504);
    const message = (err as Error).message;
    expect(message).toMatch(/refused the poll-ownership proof, and \d of at most 8 paid polls were sent/);
    expect(message).toMatch(/The submit was already paid/);
    // concrete resume steps: the raw poll URL, the job id, and the exact proof
    expect(message).toContain("https://sol.blockrun.ai/api/v1/images/generations/img_1");
    expect(message).toContain("To resume job img_1");
    expect(message).toContain("x-poll-signature");
    expect(message).toContain('"blockrun-poll:v1:image:img_1:<unix seconds>"');
  });

  it("a proof that is answered again ends the paid polling", async () => {
    let proofs = 0;
    const calls = stubFetch((call) => {
      if (hasProof(call)) {
        proofs++;
        if (proofs === 1) return res(404, { error: "Job not found" }); // a blip
        return proofs < 4 ? res(202, { status: "in_progress" }) : res(200, { status: "completed", data: [{ url: "u" }] });
      }
      if (!hasPayment(call)) return res(402, challenge());
      return res(202, { status: "in_progress" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)({ id: "a", poll_url: "/api/v1/audio/generations/a" }, 2_000, "audio", 10);
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(1); // one paid poll while the proof was refused, none after
    expect(calls.filter(hasPayment)).toHaveLength(1);
  });

  it("the cap still holds when a finished video's payment keeps being re-asked", async () => {
    // Proof mode: every proof reads finished-and-unpaid, every paid poll answers
    // settlement-in-progress. MAX_PAID_POLL_REFUSALS (4) ends it first.
    stubFetch((call) => (hasPayment(call)
      ? res(402, { error: "Payment settlement in progress" })
      : res(402, { ...challenge(), status: "completed" })));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "v", poll_url: "/api/v1/videos/generations/v" }, 5_000, "video", 1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect(signed.length).toBeLessThanOrEqual(8);
  });
});

describe("a paid poll answered 503/504", () => {
  it.each([503, 504])("proof mode: a finished video's paid polls that keep answering %s stop after 4 payments", async (status) => {
    stubFetch((call) => (hasPayment(call)
      ? res(status, { error: "Service Unavailable" })
      : res(402, { ...challenge(), status: "completed" })));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "v", poll_url: "/api/v1/videos/generations/v" }, 2_000, "video", 1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(new RegExp(`answered HTTP ${status}`));
    // The payment reached the gateway with no verdict: say it may still settle.
    expect((err as Error).message).toMatch(/may still settle/);
    expect(retryDisposition(err)).toBe("paid-or-in-doubt");
    expect(signed).toHaveLength(4);
  });

  it.each([503, 504])("fallback: a transient %s does not abandon the job; the signature cap bounds it", async (status) => {
    let paid = 0;
    stubFetch((call) => {
      if (hasProof(call)) return res(404, { error: "Job not found" });
      if (!hasPayment(call)) return res(402, challenge());
      return ++paid <= 5
        ? res(status, { error: "Service Unavailable" })
        : res(200, { status: "completed", data: [{ url: "u" }] });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 800, "image", 1);
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(6);
  });

  it("control: a paid 202 (not done yet) does not count", async () => {
    let paid = 0;
    stubFetch((call) => {
      if (hasProof(call)) return res(402, { error: "Payment Required" });
      if (!hasPayment(call)) return res(402, challenge());
      return ++paid < 6
        ? res(202, { status: "in_progress" })
        : res(200, { status: "completed", data: [{ url: "u" }] });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 800, "image", 1);
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(6);
  });
});

describe("proofs are dated on the gateway's clock", () => {
  const SKEW_S = 400; // past the gateway's 300s tolerance
  const gatewayNow = () => Date.now() + SKEW_S * 1000;
  /** A gateway whose clock runs SKEW_S ahead and refuses a proof more than 300s off it. */
  function skewedGateway(kind: "image" | "video"): Call[] {
    return stubFetch((call) => {
      const date = { date: new Date(gatewayNow()).toUTCString() };
      if (!hasProof(call)) return res(402, challenge(), date);
      const ts = Number(Object.entries(call.headers).find(([k]) => k.toLowerCase() === "x-poll-timestamp")![1]);
      if (Math.abs(gatewayNow() / 1000 - ts) > 300) return res(kind === "video" ? 400 : 404, { error: "Invalid job id" }, date);
      return res(200, { status: "completed", data: [{ url: "u" }] }, date);
    });
  }

  it("a refusal whose Date shows this clock is off re-dates the proof instead of paying", async () => {
    const calls = skewedGateway("image");
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 2_000, "image", 1);
    expect(out.status).toBe("completed");
    expect(calls.filter(hasProof)).toHaveLength(2);
    expect(signed).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("the submit's Date corrects the very first proof", async () => {
    const calls = skewedGateway("video");
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const out = await follow(client)(
      { id: "v", poll_url: "/api/v1/videos/generations/v" }, 2_000, "video", 1,
      { headers: new Headers({ date: new Date(gatewayNow()).toUTCString() }) }
    );
    expect(out.status).toBe("completed");
    expect(calls.filter(hasProof)).toHaveLength(1);
    expect(signed).toHaveLength(0);
  });

  it("control: a skew under a minute is not corrected (a synced machine signs as before)", async () => {
    let ts = 0;
    stubFetch((call) => {
      ts = Number(Object.entries(call.headers).find(([k]) => k.toLowerCase() === "x-poll-timestamp")![1]);
      return res(200, { status: "completed", data: [{ url: "u" }] });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    await follow(client)(
      { id: "i", poll_url: "/api/v1/images/generations/i" }, 2_000, "image", 1,
      { headers: new Headers({ date: new Date(Date.now() + 30_000).toUTCString() }) }
    );
    expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(5);
  });
});
