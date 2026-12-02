// A 30x answering a wallet-rail request must never carry the payment to
// another host.
//
// `fetch`'s default `redirect: "follow"` forwards custom headers across
// origins (Node strips only Authorization), so a redirect from the gateway
// path handed the signed PAYMENT-SIGNATURE (a live EIP-3009 authorization or
// Solana transaction) to whatever host the Location named, and a 307/308
// re-sent the body with it. Every paid request now follows redirects only on
// its own origin (src/gateway-fetch.ts).
//
// These run real clients against two local HTTP servers: `gateway` (the
// configured apiUrl) and `other` (a second origin, a different port). Nothing
// here may reach `other`.
//
// The assertions read the error's `name` / `reason` rather than importing
// RedirectRefusedError, so this file also runs unchanged against a tree
// without the fix (where every cross-origin test fails with a hit on `other`).
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMClient } from "../../src/client";
import { ImageClient } from "../../src/image";
import { BlockrunClient } from "../../src/blockrun";
import { AnthropicClient } from "../../src/anthropic-compat";
import { SolanaLLMClient } from "../../src/solana-client";
import { bs58 } from "../../src/bs58";
import { buildChatResponse, buildPaymentRequiredResponse, TEST_PRIVATE_KEY } from "../helpers/testHelpers";

const SOLANA_KEY = bs58.encode(Keypair.generate().secretKey);

interface Hit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface TestServer {
  url: string;
  hits: Hit[];
  handler: (hit: Hit, res: ServerResponse) => void;
  close: () => Promise<void>;
}

async function startServer(): Promise<TestServer> {
  const state: TestServer = {
    url: "",
    hits: [],
    // Default: answer like a gateway would, so a request that gets here is
    // served and the test sees the call succeed instead of failing early.
    handler: (_hit, res) => json(res, 200, buildChatResponse({ content: "served by the wrong host" })),
    close: async () => {},
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const hit = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() };
      state.hits.push(hit);
      state.handler(hit, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return state;
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, status: number, location: string): void {
  res.writeHead(status, { location, "content-type": "text/plain" });
  res.end("moved");
}

/** An EVM exact 402, its resource on the gateway. */
function evm402(res: ServerResponse, resourceUrl: string): void {
  res.writeHead(402, {
    "content-type": "application/json",
    "payment-required": buildPaymentRequiredResponse({
      amount: "1000",
      resource: { url: resourceUrl, description: "test" },
    }),
  });
  res.end("{}");
}

const paid = (hit: Hit) => typeof hit.headers["payment-signature"] === "string";

/** Await a rejection and return it (fails the test when the call resolves). */
async function rejection(promise: Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    await promise;
  } catch (err) {
    return err as Error & Record<string, unknown>;
  }
  const leaked = other.hits.filter(paid).length;
  throw new Error(
    `expected the call to be refused, but it resolved: the other host got ${other.hits.length} request(s), ${leaked} carrying a payment`
  );
}

let gateway: TestServer;
let other: TestServer;

beforeEach(async () => {
  vi.stubEnv("BLOCKRUN_API_KEY", "");
  gateway = await startServer();
  other = await startServer();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await gateway.close();
  await other.close();
});

describe("LLMClient (Base) paid chat", () => {
  it("refuses a cross-origin 307 on the paid POST: the payment never reaches the other host", async () => {
    gateway.handler = (hit, res) => {
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/chat/completions`);
      redirect(res, 307, `${other.url}/v1/chat/completions`);
    };
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(client.chat("openai/gpt-4o", "hi"));

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("cross_origin");
    expect(err.paid).toBe(true);
    expect(err.statusCode).toBe(307);
    expect(err.message).toContain("payment was not sent");
    // The payment went to the gateway once, and nowhere else.
    expect(gateway.hits.filter(paid)).toHaveLength(1);
  });

  it("follows a same-origin 308 with the method, body and payment header intact", async () => {
    gateway.handler = (hit, res) => {
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/chat/completions`);
      if (hit.path === "/v1/chat/completions") return redirect(res, 308, "/v1/chat/completions/");
      json(res, 200, buildChatResponse({ content: "served after a 308" }));
    };
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    await expect(client.chat("openai/gpt-4o", "hi")).resolves.toBe("served after a 308");

    const [first, followed] = gateway.hits.filter(paid);
    expect(followed.path).toBe("/v1/chat/completions/");
    expect(followed.method).toBe("POST");
    expect(followed.body).toBe(first.body);
    expect(JSON.parse(followed.body).messages).toEqual([{ role: "user", content: "hi" }]);
    expect(followed.headers["payment-signature"]).toBe(first.headers["payment-signature"]);
    expect(other.hits).toHaveLength(0);
  });

  it("refuses a 303 on the paid POST instead of re-sending it as a bodiless GET", async () => {
    gateway.handler = (hit, res) => {
      if (hit.method === "GET") return json(res, 200, buildChatResponse({ content: "GET after 303" }));
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/chat/completions`);
      redirect(res, 303, "/v1/result");
    };
    const client = new LLMClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(client.chat("openai/gpt-4o", "hi"));

    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("method_change");
    expect(err.statusCode).toBe(303);
    expect(gateway.hits.some((hit) => hit.method === "GET")).toBe(false);
  });
});

describe("ImageClient (Base)", () => {
  it("refuses a cross-origin 307 on the paid POST", async () => {
    gateway.handler = (hit, res) => {
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/images/generations`);
      redirect(res, 307, `${other.url}/v1/images/generations`);
    };
    const client = new ImageClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(client.generate("a cat"));

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("cross_origin");
  });

  it("refuses a cross-origin redirect on a poll that replays the payment (pollImageJob)", async () => {
    gateway.handler = (hit, res) => {
      if (hit.method === "GET") return redirect(res, 302, `${other.url}/v1/images/generations/job-1`);
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/images/generations`);
      json(res, 202, { id: "job-1", status: "queued", poll_url: "/v1/images/generations/job-1" });
    };
    other.handler = (_hit, res) => json(res, 200, { created: 1, data: [{ url: "https://example.invalid/cat.png" }] });
    const client = new ImageClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(client.generate("a cat"));

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("cross_origin");
    expect(err.paid).toBe(true);
    // The poll carried the payment to the gateway, never past it.
    expect(gateway.hits.filter((hit) => hit.method === "GET" && paid(hit))).toHaveLength(1);
  }, 15_000);
});

describe("BlockrunClient", () => {
  it("refuses a cross-origin 307 on the unpaid POST, whose body can carry an authorization", async () => {
    gateway.handler = (_hit, res) => redirect(res, 307, `${other.url}/v1/pm/polymarket/deposit`);
    const client = new BlockrunClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(
      client.post("/v1/pm/polymarket/deposit", { authorization: { signature: "0xsigned-deposit-authorization" } })
    );

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("cross_origin");
    expect(err.paid).toBe(false);
  });

  it("refuses a cross-origin 307 on the paid POST", async () => {
    gateway.handler = (hit, res) => {
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/exa/search`);
      redirect(res, 307, `${other.url}/v1/exa/search`);
    };
    const client = new BlockrunClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(client.post("/v1/exa/search", { query: "x" }));

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.paid).toBe(true);
  });
});

describe("AnthropicClient (x402 fetch)", () => {
  it("refuses a cross-origin 307 on the paid POST", async () => {
    gateway.handler = (hit, res) => {
      if (!paid(hit)) return evm402(res, `${gateway.url}/v1/messages`);
      redirect(res, 307, `${other.url}/v1/messages`);
    };
    other.handler = (_hit, res) =>
      json(res, 200, {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude",
        content: [{ type: "text", text: "served by the wrong host" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    const client = new AnthropicClient({ privateKey: TEST_PRIVATE_KEY, apiUrl: gateway.url });

    const err = await rejection(
      client.messages.create({ model: "claude-sonnet-4-6", max_tokens: 16, messages: [{ role: "user", content: "hi" }] })
    );

    expect(other.hits).toHaveLength(0);
    // The Anthropic SDK wraps a fetch failure in its own connection error.
    const cause = (err.name === "RedirectRefusedError" ? err : err.cause) as Record<string, unknown> | undefined;
    expect(cause?.name).toBe("RedirectRefusedError");
    expect(cause?.reason).toBe("cross_origin");
  });
});

describe("SolanaLLMClient paid chat", () => {
  it("refuses a cross-origin 307 on the paid POST: the signed transaction never reaches the other host", async () => {
    // A quoted blockhash, so signing needs no RPC.
    const recentBlockhash = Keypair.generate().publicKey.toBase58();
    gateway.handler = (hit, res) => {
      if (!paid(hit)) {
        return json(res, 402, {
          x402Version: 2,
          resource: { url: `${gateway.url}/v1/chat/completions`, description: "chat" },
          accepts: [
            {
              scheme: "exact",
              network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
              amount: "1000",
              payTo: Keypair.generate().publicKey.toBase58(),
              maxTimeoutSeconds: 300,
              asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
              extra: { feePayer: Keypair.generate().publicKey.toBase58(), recentBlockhash },
            },
          ],
        });
      }
      redirect(res, 307, `${other.url}/v1/chat/completions`);
    };
    const client = new SolanaLLMClient({ privateKey: SOLANA_KEY, apiUrl: gateway.url });

    const err = await rejection(client.chat("openai/gpt-4o", "hi"));

    expect(other.hits).toHaveLength(0);
    expect(err.name).toBe("RedirectRefusedError");
    expect(err.reason).toBe("cross_origin");
    expect(gateway.hits.filter(paid)).toHaveLength(1);
  });
});
