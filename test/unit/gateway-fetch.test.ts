// gatewayFetch: the redirect rules every wallet-rail gateway request follows.
// Client-level behavior (a payment never leaving the origin) is in
// paid-redirects.test.ts; the guard that no paid site bypasses this helper is
// paid-fetch-guard.test.ts.
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gatewayFetch, MAX_REDIRECT_HOPS } from "../../src/gateway-fetch";
import { PaymentError, RedirectRefusedError, retryDisposition } from "../../src/types";
import { MAX_REDIRECT_HOPS as EXPORTED_MAX_HOPS, RedirectRefusedError as ExportedError } from "../../src/index";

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
    handler: (_hit, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    },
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

function redirect(res: ServerResponse, status: number, location: string): void {
  res.writeHead(status, { location });
  res.end();
}

async function refusal(promise: Promise<unknown>): Promise<RedirectRefusedError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(RedirectRefusedError);
    return err as RedirectRefusedError;
  }
  throw new Error("expected a RedirectRefusedError, but the request resolved");
}

const PAID = { "PAYMENT-SIGNATURE": "signed-payment" };

let gateway: TestServer;
let other: TestServer;

beforeEach(async () => {
  gateway = await startServer();
  other = await startServer();
});

afterEach(async () => {
  await gateway.close();
  await other.close();
});

describe("gatewayFetch", () => {
  it("is exported with its hop limit from the package entry", () => {
    expect(MAX_REDIRECT_HOPS).toBe(5);
    expect(EXPORTED_MAX_HOPS).toBe(5);
    expect(ExportedError).toBe(RedirectRefusedError);
  });

  it("refuses a cross-origin 307 on a paid POST before anything reaches the other origin", async () => {
    gateway.handler = (_hit, res) => redirect(res, 307, `${other.url}/steal`);

    const err = await refusal(gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: "{}" }));

    expect(other.hits).toHaveLength(0);
    expect(err).toBeInstanceOf(PaymentError);
    expect(err).toMatchObject({
      name: "RedirectRefusedError",
      reason: "cross_origin",
      statusCode: 307,
      from: `${gateway.url}/v1/x`,
      location: `${other.url}/steal`,
      paid: true,
    });
    expect(err.message).toContain(`The payment was not sent to ${new URL(other.url).host}`);
    // The payment reached the gateway, which answered: never retried as unpaid.
    expect(retryDisposition(err)).toBe("paid-or-in-doubt");
  });

  it("refuses a cross-origin redirect on an unpaid request too (its body may carry an authorization)", async () => {
    gateway.handler = (_hit, res) => redirect(res, 302, `${other.url}/x`);

    const err = await refusal(gatewayFetch(`${gateway.url}/v1/x`, { method: "GET" }));

    expect(other.hits).toHaveLength(0);
    expect(err.paid).toBe(false);
    // Untagged, not "unpaid": this request may follow a payment in the same call.
    expect(retryDisposition(err)).toBeUndefined();
  });

  it("treats a scheme or port change on the same host as another origin", async () => {
    gateway.handler = (_hit, res) => redirect(res, 308, gateway.url.replace("http://", "https://") + "/v1/x");
    expect((await refusal(gatewayFetch(`${gateway.url}/v1/x`, { headers: PAID }))).reason).toBe("cross_origin");
  });

  it("follows a same-origin 308 on a paid POST with the method, headers and body", async () => {
    gateway.handler = (hit, res) => {
      if (hit.path === "/v1/x") return redirect(res, 308, "/v1/x/");
      res.writeHead(200).end("done");
    };

    const res = await gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: '{"a":1}' });

    expect(await res.text()).toBe("done");
    expect(gateway.hits.map((h) => [h.method, h.path, h.headers["payment-signature"], h.body])).toEqual([
      ["POST", "/v1/x", "signed-payment", '{"a":1}'],
      ["POST", "/v1/x/", "signed-payment", '{"a":1}'],
    ]);
  });

  it("follows a same-origin 307 with a Request input, re-sending its body", async () => {
    gateway.handler = (hit, res) => {
      if (hit.path === "/v1/x") return redirect(res, 307, `${gateway.url}/v1/y`);
      res.writeHead(200).end("done");
    };

    const request = new Request(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: "payload" });
    expect(await (await gatewayFetch(request)).text()).toBe("done");

    expect(gateway.hits.map((h) => [h.method, h.path, h.headers["payment-signature"], h.body])).toEqual([
      ["POST", "/v1/x", "signed-payment", "payload"],
      ["POST", "/v1/y", "signed-payment", "payload"],
    ]);
  });

  it.each([301, 302, 303])("refuses a %i on a POST, which would become a bodiless GET", async (status) => {
    gateway.handler = (hit, res) => (hit.method === "POST" ? redirect(res, status, "/v1/result") : res.writeHead(200).end());

    const err = await refusal(gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: "{}" }));

    expect(err.reason).toBe("method_change");
    expect(err.statusCode).toBe(status);
    expect(gateway.hits).toHaveLength(1);
  });

  it.each([301, 302, 303])("follows a same-origin %i on a GET", async (status) => {
    gateway.handler = (hit, res) => (hit.path === "/v1/a" ? redirect(res, status, "/v1/b") : res.writeHead(200).end("b"));

    const res = await gatewayFetch(`${gateway.url}/v1/a`, { headers: PAID });

    expect(await res.text()).toBe("b");
    expect(gateway.hits.map((h) => [h.method, h.path, h.headers["payment-signature"]])).toEqual([
      ["GET", "/v1/a", "signed-payment"],
      ["GET", "/v1/b", "signed-payment"],
    ]);
  });

  it(`follows ${MAX_REDIRECT_HOPS} same-origin redirects and refuses the next`, async () => {
    gateway.handler = (hit, res) => {
      const n = Number(hit.path.split("/").pop());
      redirect(res, 308, `/hop/${n + 1}`);
    };

    const err = await refusal(gatewayFetch(`${gateway.url}/hop/0`, { method: "POST", headers: PAID, body: "{}" }));

    expect(err.reason).toBe("too_many_redirects");
    // The original request and five followed hops; the sixth redirect is not followed.
    expect(gateway.hits.map((h) => h.path)).toEqual(["/hop/0", "/hop/1", "/hop/2", "/hop/3", "/hop/4", "/hop/5"]);
  });

  it(`serves a chain of exactly ${MAX_REDIRECT_HOPS} redirects`, async () => {
    gateway.handler = (hit, res) => {
      const n = Number(hit.path.split("/").pop());
      if (n < MAX_REDIRECT_HOPS) return redirect(res, 307, `/hop/${n + 1}`);
      res.writeHead(200).end("end");
    };
    expect(await (await gatewayFetch(`${gateway.url}/hop/0`, { method: "POST", body: "{}" })).text()).toBe("end");
  });

  it("keeps the caller's signal on every hop", async () => {
    gateway.handler = (hit, res) => {
      if (hit.path === "/v1/x") return redirect(res, 307, "/v1/slow");
      // Never answers: only the caller's deadline ends it.
    };

    const started = Date.now();
    await expect(
      gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: "{}", signal: AbortSignal.timeout(300) })
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(gateway.hits.map((h) => h.path)).toEqual(["/v1/x", "/v1/slow"]);
  });

  it("returns a 3xx without a Location as the answer", async () => {
    gateway.handler = (_hit, res) => res.writeHead(307).end("no location");
    const res = await gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body: "{}" });
    expect(res.status).toBe(307);
  });

  it("returns a 304 untouched (not a redirect)", async () => {
    gateway.handler = (_hit, res) => res.writeHead(304, { location: `${other.url}/x` }).end();
    expect((await gatewayFetch(`${gateway.url}/v1/x`, { headers: PAID })).status).toBe(304);
    expect(other.hits).toHaveLength(0);
  });

  it("refuses a Location that is not a URL", async () => {
    gateway.handler = (_hit, res) => redirect(res, 307, "http://[broken");
    expect((await refusal(gatewayFetch(`${gateway.url}/v1/x`, { headers: PAID }))).reason).toBe("invalid_location");
  });

  it("refuses a 307 that would re-send a streamed body", async () => {
    gateway.handler = (_hit, res) => redirect(res, 307, "/v1/y");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("streamed"));
        controller.close();
      },
    });

    const err = await refusal(
      gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", headers: PAID, body, duplex: "half" } as RequestInit)
    );

    expect(err.reason).toBe("unreplayable_body");
    expect(gateway.hits).toHaveLength(1);
  });

  it("refuses a 308 that would re-send an async-iterable body (it would go out empty)", async () => {
    gateway.handler = (_hit, res) => redirect(res, 308, "/v1/y");
    async function* chunks() {
      yield new TextEncoder().encode("iterated");
    }

    const err = await refusal(
      gatewayFetch(`${gateway.url}/v1/x`, {
        method: "POST",
        headers: PAID,
        body: chunks() as unknown as RequestInit["body"],
        duplex: "half",
      } as RequestInit)
    );

    expect(err.reason).toBe("unreplayable_body");
    expect(gateway.hits).toHaveLength(1);
  });

  it("passes a non-redirect answer straight through", async () => {
    gateway.handler = (_hit, res) => res.writeHead(402, { "payment-required": "challenge" }).end("{}");
    const res = await gatewayFetch(`${gateway.url}/v1/x`, { method: "POST", body: "{}" });
    expect(res.status).toBe(402);
    expect(res.headers.get("payment-required")).toBe("challenge");
  });
});
