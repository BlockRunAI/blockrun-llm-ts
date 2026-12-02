// The two refusals every signer makes before it signs anything:
//
//   1. Authorization lifetime. `validBefore = now + maxTimeoutSeconds` had no
//      ceiling, and the video / BlockrunClient floors (`Math.max(…, 600)`) sat on
//      top of whatever the 402 asked for, so a 402 could get an authorization that
//      stays spendable for days. Both signers now refuse a lifetime outside
//      (0, 3600] seconds. BlockRun's gateways ask for 300 (600 on media routes);
//      3600 only for Solana batch-settlement, which @x402/svm signs, not these.
//
//   2. `maxCostPerCall`. An opt-in per-client ceiling in USD, checked against
//      the amount actually signed, on the EVM and the Solana exact signer. Over
//      it: SpendLimitError, and nothing is signed or sent.
//
// Only `fetch` is faked for the clients; the signers are real, with spies on
// the one call that produces a signature on each chain.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const viemSign = vi.hoisted(() => ({ calls: 0 }));
vi.mock("viem/accounts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem/accounts")>();
  return {
    ...actual,
    signTypedData: async (...args: Parameters<typeof actual.signTypedData>) => {
      viemSign.calls++;
      return actual.signTypedData(...args);
    },
  };
});

const {
  createPaymentPayload,
  createSolanaPaymentPayload,
  MAX_AUTHORIZATION_SECONDS,
  __resetSolanaPaymentCaches,
} = await import("../../src/x402");
const {
  LLMClient,
  ImageClient,
  VideoClient,
  BlockrunClient,
  OpenAI,
  SolanaLLMClient,
  PaymentError,
  SpendLimitError,
} = await import("../../src/index");
const { TEST_ACCOUNT, TEST_PRIVATE_KEY, TEST_RECIPIENT, buildChatResponse } = await import("../helpers/testHelpers");

const SOL_PAYER = Keypair.generate();
const SOL_KEY = bs58.encode(SOL_PAYER.secretKey);
const SOL_RECIPIENT = Keypair.generate().publicKey.toBase58();
const SOL_FEE_PAYER = Keypair.generate().publicKey.toBase58();
// A quoted blockhash keeps the Solana signer off the network entirely.
const QUOTED_BLOCKHASH = Keypair.generate().publicKey.toBase58();
const SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const USDC_SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const decode = (payload: string) => JSON.parse(atob(payload));

let solanaSigns: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  viemSign.calls = 0;
  __resetSolanaPaymentCaches();
  solanaSigns = vi.spyOn(VersionedTransaction.prototype, "sign");
  vi.stubEnv("BLOCKRUN_API_KEY", "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function evmPay(options: Parameters<typeof createPaymentPayload>[5] = {}, amount = "1000") {
  return createPaymentPayload(TEST_PRIVATE_KEY, TEST_ACCOUNT.address, TEST_RECIPIENT, amount, "eip155:8453", options);
}

function solPay(options: Parameters<typeof createSolanaPaymentPayload>[5] = {}, amount = "1000") {
  return createSolanaPaymentPayload(
    SOL_PAYER.secretKey,
    SOL_PAYER.publicKey.toBase58(),
    SOL_RECIPIENT,
    amount,
    SOL_FEE_PAYER,
    { extra: { feePayer: SOL_FEE_PAYER, recentBlockhash: QUOTED_BLOCKHASH }, ...options }
  );
}

describe("authorization lifetime is bounded at the signers", () => {
  it("the ceiling is one hour", () => {
    expect(MAX_AUTHORIZATION_SECONDS).toBe(3600);
  });

  it.each([
    ["more than an hour", 3601],
    ["a day", 86_400],
    ["negative", -1],
    ["fractional", 300.5],
    ["NaN-free but non-numeric text", "soon" as unknown as number],
    ["a numeric string over the ceiling", "999999" as unknown as number],
  ])("EVM: refuses %s and signs nothing", async (_label, seconds) => {
    const err = await evmPay({ maxTimeoutSeconds: seconds }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect((err as Error).message).toMatch(/Nothing was signed/);
    expect(viemSign.calls).toBe(0);
  });

  it.each([
    ["more than an hour", 3601],
    ["a day", 86_400],
    ["negative", -1],
  ])("Solana: refuses %s and signs nothing", async (_label, seconds) => {
    const err = await solPay({ maxTimeoutSeconds: seconds }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect(solanaSigns).not.toHaveBeenCalled();
  });

  it("EVM: exactly 3600 is allowed and is what validBefore spans", async () => {
    const before = Math.floor(Date.now() / 1000);
    const payment = decode(await evmPay({ maxTimeoutSeconds: 3600 }));
    const validBefore = Number(payment.payload.authorization.validBefore);
    expect(validBefore - before).toBeGreaterThanOrEqual(3600);
    expect(validBefore - before).toBeLessThanOrEqual(3601);
    expect(payment.accepted.maxTimeoutSeconds).toBe(3600);
  });

  it("Solana: exactly 3600 is allowed", async () => {
    const payment = decode(await solPay({ maxTimeoutSeconds: 3600 }));
    expect(payment.accepted.maxTimeoutSeconds).toBe(3600);
    expect(solanaSigns).toHaveBeenCalledTimes(1);
  });

  it("unset or 0 keeps the 300s default; a numeric string is read as its number", async () => {
    expect(decode(await evmPay()).accepted.maxTimeoutSeconds).toBe(300);
    expect(decode(await evmPay({ maxTimeoutSeconds: 0 })).accepted.maxTimeoutSeconds).toBe(300);
    const asText = decode(await evmPay({ maxTimeoutSeconds: "600" as unknown as number }));
    expect(asText.accepted.maxTimeoutSeconds).toBe(600);
    // Unconverted, "600" concatenated onto the timestamp: a validBefore centuries out.
    const span = Number(asText.payload.authorization.validBefore) - Math.floor(Date.now() / 1000);
    expect(span).toBeLessThanOrEqual(601);
  });

  // The callers' floors: VideoClient and BlockrunClient sign Math.max(402, 600).
  const longLived402 = (seconds: number) => () =>
    new Response("{}", {
      status: 402,
      headers: {
        "payment-required": btoa(JSON.stringify({
          x402Version: 2,
          accepts: [{
            scheme: "exact",
            network: "eip155:8453",
            amount: "1000",
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            payTo: TEST_RECIPIENT,
            maxTimeoutSeconds: seconds,
            extra: { name: "USD Coin", version: "2" },
          }],
        })),
      },
    });

  it.each([
    ["VideoClient.generate", () => new VideoClient({ privateKey: TEST_PRIVATE_KEY }).generate("a wave")],
    ["BlockrunClient.poll", () => new BlockrunClient({ privateKey: TEST_PRIVATE_KEY }).poll("/v1/videos/generations", { prompt: "x" })],
    ["BlockrunClient.get", () => new BlockrunClient({ privateKey: TEST_PRIVATE_KEY }).get("/v1/pm/markets")],
  ])("%s: a 402 asking for a week is refused, and nothing paid is sent", async (_label, call) => {
    const sent: Array<string | null> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("PAYMENT-SIGNATURE"));
      return longLived402(604_800)();
    }));
    await expect(call()).rejects.toThrow(/authorization valid for 604800 seconds/);
    expect(sent).toEqual([null]);
    expect(viemSign.calls).toBe(0);
  });
});

describe("maxCostPerCall: SpendLimitError before anything is signed", () => {
  it("EVM signer: an amount over maxAmount throws SpendLimitError and signs nothing", async () => {
    const err = await evmPay({ maxAmount: 999n }, "1000").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpendLimitError);
    expect(err).toBeInstanceOf(PaymentError);
    expect(err).toMatchObject({ quotedUsd: 0.001, limitUsd: 0.000999, scope: "call" });
    expect(viemSign.calls).toBe(0);
  });

  it("is never transient: smart routing does not try another model after declining on cost", async () => {
    const { isTransientError } = await import("../../src/router-adapter");
    const { withDisposition } = await import("../../src/types");
    const err = new SpendLimitError("over", { quotedUsd: 2, limitUsd: 1 });
    expect(isTransientError(withDisposition(err, "unpaid"))).toBe(false);
  });

  it("EVM signer: an amount equal to maxAmount is signed", async () => {
    await evmPay({ maxAmount: 1000n }, "1000");
    expect(viemSign.calls).toBe(1);
  });

  it("Solana signer: an amount over maxAmount throws SpendLimitError and signs nothing", async () => {
    const err = await solPay({ maxAmount: 999n }, "1000").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpendLimitError);
    expect(solanaSigns).not.toHaveBeenCalled();
  });

  it("Solana signer: an amount equal to maxAmount is signed", async () => {
    await solPay({ maxAmount: 1000n }, "1000");
    expect(solanaSigns).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "1" as unknown as number])(
    "a client refuses maxCostPerCall %s at construction",
    (bad) => {
      expect(() => new LLMClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: bad })).toThrow(/maxCostPerCall/);
    }
  );

  /** A $1.00 EVM quote on every unpaid request; `paid` answers each signed one. */
  function evmGateway(paid: () => Response) {
    const sent: Array<string | null> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
      sent.push(signature);
      if (!signature) {
        return new Response("{}", {
          status: 402,
          headers: {
            "payment-required": btoa(JSON.stringify({
              x402Version: 2,
              accepts: [{
                scheme: "exact",
                network: "eip155:8453",
                amount: "1000000",
                asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                payTo: TEST_RECIPIENT,
                maxTimeoutSeconds: 300,
                extra: { name: "USD Coin", version: "2" },
              }],
            })),
          },
        });
      }
      return paid();
    }));
    return sent;
  }
  const chatOk = () => Response.json(buildChatResponse());

  const evmCalls: Array<[string, (limit: number) => Promise<unknown>, () => Response]> = [
    ["LLMClient.chatCompletion", (limit) => new LLMClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: limit })
      .chatCompletion("openai/gpt-5.4", [{ role: "user", content: "hi" }]), chatOk],
    ["LLMClient.chatCompletionStream", (limit) => new LLMClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: limit })
      .chatCompletionStream("openai/gpt-5.4", [{ role: "user", content: "hi" }]),
      () => new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })],
    ["OpenAI chat.completions.create", (limit) => new OpenAI({ walletKey: TEST_PRIVATE_KEY, maxCostPerCall: limit })
      .chat.completions.create({ model: "openai/gpt-5.4", messages: [{ role: "user", content: "hi" }] }), chatOk],
    ["ImageClient.generate", (limit) => new ImageClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: limit })
      .generate("a cat"), () => Response.json({ created: 1, data: [{ url: "https://x/c.png" }] })],
    ["BlockrunClient.get", (limit) => new BlockrunClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: limit })
      .get("/v1/pm/markets"), () => Response.json({ ok: true })],
  ];

  it.each(evmCalls)("%s: a $1.00 quote over a $0.50 limit is refused; nothing paid is sent", async (_label, call, paid) => {
    const sent = evmGateway(paid);
    const err = await call(0.5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpendLimitError);
    expect(err).toMatchObject({ quotedUsd: 1, limitUsd: 0.5 });
    expect(sent).toEqual([null]);
    expect(viemSign.calls).toBe(0);
  });

  it.each(evmCalls)("%s (control): a $1.00 limit lets the $1.00 quote through", async (_label, call, paid) => {
    const sent = evmGateway(paid);
    await call(1);
    expect(sent).toEqual([null, expect.any(String)]);
    expect(viemSign.calls).toBe(1);
  });

  it("VideoClient.generate: refused at the submit, before anything is signed", async () => {
    const sent = evmGateway(() => Response.json({ id: "j", poll_url: "/api/v1/videos/generations/j" }, { status: 202 }));
    const err = await new VideoClient({ privateKey: TEST_PRIVATE_KEY, maxCostPerCall: 0.25 })
      .generate("a wave").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpendLimitError);
    expect(sent).toEqual([null]);
  });

  it("SolanaLLMClient.chatCompletion: refused on the Solana signer, nothing sent", async () => {
    const sent: Array<string | null> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("PAYMENT-SIGNATURE"));
      return Response.json({
        x402Version: 2,
        accepts: [{
          scheme: "exact",
          network: SOLANA_NETWORK,
          amount: "2000000",
          asset: USDC_SOLANA,
          payTo: SOL_RECIPIENT,
          maxTimeoutSeconds: 300,
          extra: { feePayer: SOL_FEE_PAYER, recentBlockhash: QUOTED_BLOCKHASH },
        }],
      }, { status: 402 });
    }));
    const client = new SolanaLLMClient({ privateKey: SOL_KEY, maxCostPerCall: 1.5 });
    const err = await client.chatCompletion("openai/gpt-5.4", [{ role: "user", content: "hi" }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpendLimitError);
    expect(err).toMatchObject({ quotedUsd: 2, limitUsd: 1.5 });
    expect(sent).toEqual([null]);
    expect(solanaSigns).not.toHaveBeenCalled();
  });
});
