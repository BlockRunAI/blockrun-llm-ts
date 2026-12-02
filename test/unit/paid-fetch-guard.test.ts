// Guard: no request that can carry a payment may bypass gatewayFetch.
//
// `fetch` follows redirects to any origin and forwards custom headers there,
// so one raw `fetch` on a paid path hands a signed PAYMENT-SIGNATURE to
// whatever host a 30x names (see src/gateway-fetch.ts). This walks the
// TypeScript AST of every file in src/ and fails on any use of the global
// `fetch` (a call, a reference, `globalThis.fetch`) outside the short list
// below, each of which carries no payment or refuses redirects itself.
//
// Adding a gateway request: call the client's fetchWithTimeout, or
// gatewayFetch directly. Do not add an entry here for a request that can
// carry a payment, in a header or in its body.
import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");

/** Uses of the global fetch that are allowed, per file, and why. */
const ALLOWED: Record<string, { count: number; why: string }> = {
  "gateway-fetch.ts": { count: 1, why: "the helper itself: redirect: \"manual\", same-origin hops only" },
  "api-key.ts": { count: 1, why: "account rail: redirect: \"error\", and it never carries a payment" },
  "client.ts": { count: 1, why: "getBalance(): a Base RPC eth_call, no payment" },
  "solana-client.ts": { count: 1, why: "getBalance(): a Solana RPC read, no payment" },
  "solana-batch.ts": {
    count: 4,
    why: "two RPC reads with redirect: \"error\", and the rpcHeaders hook that wraps (and reassigns) the global fetch",
  },
};

const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);

interface FetchUse {
  line: number;
  text: string;
}

/** Every use of the global `fetch` in a source file. */
function globalFetchUses(fileName: string, source: string): FetchUse[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const uses: FetchUse[] = [];
  const record = (node: ts.Node) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    uses.push({ line: line + 1, text: source.split("\n")[line].trim() });
  };
  const visit = (node: ts.Node): void => {
    // globalThis.fetch / global.fetch / window.fetch / self.fetch
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "fetch" &&
      ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text)
    ) {
      record(node);
      return;
    }
    // globalThis["fetch"]
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "fetch"
    ) {
      record(node);
      return;
    }
    // A bare `fetch` used as a value: fetch(...), `: fetch)`, `?? fetch`, `{ fetch }`.
    if (ts.isIdentifier(node) && node.text === "fetch") {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isPropertyDeclaration(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isMethodSignature(parent) && parent.name === node) ||
        (ts.isParameter(parent) && parent.name === node) ||
        (ts.isVariableDeclaration(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node));
      let inType = false;
      for (let p: ts.Node | undefined = parent; p; p = p.parent) {
        if (ts.isTypeQueryNode(p) || ts.isTypeReferenceNode(p)) {
          inType = true;
          break;
        }
      }
      if (!isName && !inType) record(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return uses;
}

function sourceFiles(): string[] {
  return fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .sort();
}

const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8");

describe("paid fetch guard", () => {
  it("finds a raw fetch in a paid request (the scanner works)", () => {
    const uses = globalFetchUses(
      "x.ts",
      [
        "type F = typeof fetch;",
        "const o = { fetch: 1 }; o.fetch; api.fetch(u);",
        "await fetch(url, { headers: { 'PAYMENT-SIGNATURE': sig } });",
        "await (auth ? auth.fetch : fetch)(url);",
        "await globalThis.fetch(url);",
        "const f = opts.fetch ?? fetch;",
        "send({ fetch });",
      ].join("\n")
    );
    expect(uses.map((u) => u.line)).toEqual([3, 4, 5, 6, 7]);
  });

  it("every use of the global fetch in src/ is gatewayFetch or on the allowed list", () => {
    const found: Record<string, FetchUse[]> = {};
    for (const file of sourceFiles()) {
      const uses = globalFetchUses(file, read(file));
      if (uses.length > 0) found[file] = uses;
    }
    const unexpected = Object.entries(found)
      .filter(([file, uses]) => uses.length !== (ALLOWED[file]?.count ?? 0))
      .map(([file, uses]) => `${file}: ${uses.map((u) => `${u.line}: ${u.text}`).join(" | ")}`);
    expect(
      unexpected,
      "a request that can carry a payment must go through gatewayFetch (src/gateway-fetch.ts)"
    ).toEqual([]);
    // The list stays honest: an entry whose fetch is gone is removed.
    for (const file of Object.keys(ALLOWED)) expect(found[file]?.length ?? 0, file).toBe(ALLOWED[file].count);
  });

  it("the allowed non-gateway fetches that send custom headers refuse redirects", () => {
    expect(read("api-key.ts")).toMatch(/redirect: "error"/);
    expect(read("solana-batch.ts").match(/redirect: "error"/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("every client's fetchWithTimeout sends through gatewayFetch", () => {
    let methods = 0;
    for (const file of sourceFiles()) {
      const source = read(file);
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const visit = (node: ts.Node): void => {
        if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "fetchWithTimeout") {
          methods++;
          expect(node.getText(sf), `${file} fetchWithTimeout`).toMatch(/\bgatewayFetch\b/);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    // client, solana-client, image, blockrun, price, phone, music, portrait,
    // search, rpc, speech, surf, video, voice
    expect(methods).toBe(14);
  });

  it("every file that writes a payment header imports gatewayFetch", () => {
    const writesPayment = /["'](?:PAYMENT-SIGNATURE|X-PAYMENT)["']\s*[:,]/i;
    const offenders = sourceFiles().filter(
      (file) =>
        file !== "gateway-fetch.ts" &&
        writesPayment.test(read(file)) && !/import \{[^}]*\bgatewayFetch\b[^}]*\} from "\.\/gateway-fetch/.test(read(file))
    );
    expect(offenders).toEqual([]);
    // Not vacuous: the scan does see the paying files.
    const paying = sourceFiles().filter((file) => file !== "gateway-fetch.ts" && writesPayment.test(read(file)));
    expect(paying).toEqual(expect.arrayContaining(["client.ts", "image.ts", "blockrun.ts", "solana-client.ts", "video.ts", "music.ts"]));
  });

  it("the batch refund and the stream receipt lookup, which upstream or a default would send with fetch, use gatewayFetch", () => {
    // @x402/svm's refund sends its PAYMENT-SIGNATURE with globalThis.fetch unless handed one.
    expect(read("solana-batch.ts")).toMatch(/scheme\.refund\(url, \{[^}]*fetch: gatewayFetch[^}]*\}\)/);
    // The receipt lookup's body carries the payment header.
    expect(read("stream-receipt.ts")).toMatch(/opts\.fetch \?\? gatewayFetch/);
  });

  it("nothing in src/ asks fetch to follow redirects", () => {
    for (const file of sourceFiles()) expect(read(file), file).not.toMatch(/redirect:\s*["']follow["']/);
  });
});
