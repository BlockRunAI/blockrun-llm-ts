// followSolanaJob signs real USDC transfers on some polls: once for a finished
// video, and on every poll in the legacy x-payment fallback. These pin the
// bounds on that:
//   - Retry-After never shortens the wait below the loop's interval (a
//     `Retry-After: 0` used to spin the loop, signing on every turn in fallback);
//   - every payment a poll signs is for the submit's amount and payee;
//   - one job signs at most MAX_SIGNED_POLLS_PER_JOB (8) payments on its polls;
//   - a paid poll answered 503/504 counts against the job's refusal budget, as
//     the Go SDK's does.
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
  submit: Record<string, unknown>, budgetMs: number, kind: "video" | "audio" | "image", intervalMs?: number, terms?: Terms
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
      { id: "v", poll_url: "/api/v1/videos/generations/v" }, 10_000, "video", 1, { amount: "40000", payTo: WALLET }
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
      { id: "v", poll_url: "/api/v1/videos/generations/v" }, 10_000, "video", 1, { amount: "40000", payTo: WALLET }
    );
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(1);
  });
});

describe("one job signs a bounded number of poll payments", () => {
  it("image fallback that never finishes stops at 8 signed polls, fail-closed as a paid job", async () => {
    const calls = stubFetch((call) => {
      if (hasProof(call)) return res(402, { error: "Payment Required" });
      if (!hasPayment(call)) return res(402, challenge());
      return res(202, { status: "in_progress" });
    });
    const client = new SolanaLLMClient({ privateKey: SOL_KEY });
    const err = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 2_000, "image", 1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(/Stopped after signing 8 payments/);
    expect((err as Error).message).toMatch(/The submit was already paid\. Resume the job by polling/);
    expect(retryDisposition(err)).toBe("paid-or-in-doubt");
    expect(signed).toHaveLength(8);
    expect(calls.filter(hasPayment)).toHaveLength(8);
  });
});

describe("a paid poll answered 503/504 counts against the job", () => {
  it.each([503, 504])("video: a finished job whose paid polls keep answering %s stops after 4 payments", async (status) => {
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
    const out = await follow(client)({ id: "i", poll_url: "/api/v1/images/generations/i" }, 10_000, "image", 1);
    expect(out.status).toBe("completed");
    expect(signed).toHaveLength(6);
  });
});
