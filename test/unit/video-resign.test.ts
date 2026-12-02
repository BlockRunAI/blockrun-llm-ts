// VideoClient replays one EIP-3009 authorization (signed for 600s) on every
// poll and re-signs when a poll 402s. These pin when it may re-sign:
//   - only once the authorization it replaces has reached its validBefore: a
//     402 while it is still live is a refusal, not an expiry, and signing again
//     then would leave two spendable authorizations for one job;
//   - only for the same amount, payee and network the job was submitted for.
// Only `fetch` and the clock are faked; signing is the real EVM signer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentError, PaymentReplayError, VideoClient } from "../../src/index";
import { TEST_PRIVATE_KEY, TEST_RECIPIENT } from "../helpers/testHelpers";

const OTHER_PAYEE = "0x000000000000000000000000000000000000dEaD";

const quote = (amount = "500000", payTo: string = TEST_RECIPIENT) =>
  btoa(JSON.stringify({
    x402Version: 2,
    accepts: [{
      scheme: "exact",
      network: "eip155:8453",
      amount,
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo,
      maxTimeoutSeconds: 600,
      extra: { name: "USD Coin", version: "2" },
    }],
  }));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Gateway = {
  /** Every PAYMENT-SIGNATURE sent, in order (the submit's first). */
  signatures: string[];
  /** Unpaid requests (the submit's challenge, then any re-sign challenge). */
  challenges: number;
};

/**
 * POST: 402 → 202. Poll: `poll(elapsedSeconds, signature)` answers; the
 * re-sign challenge (an unpaid GET) is quoted from `resignQuote`.
 */
function gateway(
  poll: (elapsedS: number, signature: string, gw: Gateway) => Response,
  resignQuote = quote()
): Gateway {
  const gw: Gateway = { signatures: [], challenges: 0 };
  const started = Date.now();
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const signature = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
    if (!signature) {
      gw.challenges++;
      return new Response("{}", {
        status: 402,
        headers: { "payment-required": gw.challenges === 1 ? quote() : resignQuote },
      });
    }
    gw.signatures.push(signature);
    if (init?.method === "POST") return json(202, { id: "j", status: "queued", poll_url: "/api/v1/videos/generations/j" });
    return poll((Date.now() - started) / 1000, signature, gw);
  }));
  return gw;
}

const authorization = (signature: string) =>
  JSON.parse(atob(signature)).payload.authorization as { validBefore: string; to: string; value: string };

async function generate(): Promise<{ value?: unknown; error?: unknown }> {
  const settled = new VideoClient({ privateKey: TEST_PRIVATE_KEY }).generate("a wave").then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.advanceTimersByTimeAsync(2_000_000);
  return settled;
}

const done = () => json(200, { id: "j", status: "completed", created: 1, model: "m", data: [{ url: "https://x/v.mp4" }] });
const pending = () => json(202, { id: "j", status: "in_progress" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("BLOCKRUN_API_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("VideoClient re-signs only an expired authorization", () => {
  it("a 402 while the authorization is still live is raised, and nothing is re-signed", async () => {
    const gw = gateway(() => json(402, { error: "Payment verification failed", details: "insufficient_funds" }));
    const { error } = await generate();
    expect(error).toBeInstanceOf(PaymentError);
    expect(error).not.toBeInstanceOf(PaymentReplayError);
    expect((error as Error).message).toContain("insufficient_funds");
    expect(gw.challenges).toBe(1); // no re-sign challenge was fetched
    expect(new Set(gw.signatures).size).toBe(1);
  });

  it("a 402 after validBefore re-signs once, for the same terms, and the job completes", async () => {
    let first: string | undefined;
    const gw = gateway((_s, signature) => {
      first ??= signature;
      if (signature === first) {
        return Date.now() / 1000 > Number(authorization(first).validBefore) ? json(402, { error: "expired" }) : pending();
      }
      return done();
    });
    const { error, value } = await generate();
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ status: "completed" });
    expect(gw.challenges).toBe(2);
    const distinct = [...new Set(gw.signatures)];
    expect(distinct).toHaveLength(2);
    const [a, b] = distinct.map(authorization);
    expect(b.to).toBe(a.to);
    expect(b.value).toBe(a.value);
  });

  it("a 402 just before validBefore waits for it to pass before signing the successor", async () => {
    let first: string | undefined;
    const gw = gateway((_s, signature) => {
      first ??= signature;
      if (signature !== first) return done();
      // The gateway's clock runs ahead: it calls the authorization expired 20s early.
      return Date.now() / 1000 >= Number(authorization(first).validBefore) - 20 ? json(402, { error: "expired" }) : pending();
    });
    const { error } = await generate();
    expect(error).toBeUndefined();
    const [a, b] = [...new Set(gw.signatures)].map(authorization);
    // The successor is signed for 600s from the moment it is signed: after a's validBefore.
    expect(Number(b.validBefore) - 600).toBeGreaterThan(Number(a.validBefore));
  });

  // The Base gateway verifies on every poll of an unpaid job and refuses an
  // authorization with under 120s left (PAYMENT_WINDOW_TOO_SHORT), so on a
  // ~10 minute render the 402 arrives ~480s after signing, with ~115s left.
  const windowFloor = (floorS: number, completesAfterMs: number) => {
    const started = Date.now();
    return (_s: number, signature: string) => {
      const left = Number(authorization(signature).validBefore) - Math.floor(Date.now() / 1000);
      if (left < floorS) {
        return json(402, {
          error: "Payment verification failed",
          code: "PAYMENT_WINDOW_TOO_SHORT",
          details: `PAYMENT_WINDOW_TOO_SHORT: expires in ${left}s`,
        });
      }
      return Date.now() - started > completesAfterMs ? done() : pending();
    };
  };

  it("a ~10 minute render survives the gateway's 120s verify floor (PAYMENT_WINDOW_TOO_SHORT)", async () => {
    const gw = gateway(windowFloor(120, 600_000));
    const { error, value } = await generate();
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ status: "completed" });
    expect(gw.challenges).toBe(2);
    const [a, b] = [...new Set(gw.signatures)].map(authorization);
    expect(b).toBeDefined();
    // The successor was signed after its predecessor expired: never two live at once.
    expect(Number(b.validBefore) - 600).toBeGreaterThan(Number(a.validBefore));
  });

  it("PAYMENT_WINDOW_TOO_SHORT is an expiry signal even outside the 180s window", async () => {
    // A gateway whose floor is 300s: its 402 arrives with ~295s left.
    const gw = gateway(windowFloor(300, 400_000));
    const { error } = await generate();
    expect(error).toBeUndefined();
    const [a, b] = [...new Set(gw.signatures)].map(authorization);
    expect(b).toBeDefined();
    expect(Number(b.validBefore) - 600).toBeGreaterThan(Number(a.validBefore));
  });

  it.each([
    ["a different payee", quote("500000", OTHER_PAYEE)],
    ["a different amount", quote("900000")],
  ])("an expiry re-sign challenge asking for %s is refused; nothing new is signed", async (_label, resignQuote) => {
    let first: string | undefined;
    const gw = gateway((_s, signature) => {
      first ??= signature;
      return Date.now() / 1000 > Number(authorization(first).validBefore) ? json(402, { error: "expired" }) : pending();
    }, resignQuote);
    const { error } = await generate();
    expect(error).toBeInstanceOf(PaymentError);
    expect((error as Error).message).toMatch(/Refusing to re-sign/);
    expect(gw.challenges).toBe(2); // the challenge was read...
    expect(new Set(gw.signatures).size).toBe(1); // ...and not signed
  });
});
