import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
/**
 * BlockRun Search Client - Standalone Grok Live Search via x402 micropayments.
 *
 * Backend endpoint: POST /api/v1/search
 * Sources: `web` and `news`. The gateway rejects `x`: for X/Twitter, use chat on
 * an `xai/*` model with an `x_search` tool or `searchParameters`.
 * Pricing: a flat price per call — see https://blockrun.ai/models.
 *
 * Usage:
 *   import { SearchClient } from "@blockrun/llm";
 *
 *   const client = new SearchClient({ privateKey: "0x..." });
 *   const result = await client.search("Latest news on x402 adoption", {
 *     sources: ["web", "news"],
 *   });
 *   console.log(result.summary);
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem/accounts";
import {
  type SearchClientOptions,
  type SearchResult,
  type SearchOptions,
  APIError,
  PaymentError,
} from "./types";
import {
  createPaymentPayload,
  parsePaymentRequired,
  extractPaymentDetails,
} from "./x402";
import {
  validatePrivateKey,
  validateApiUrl,
  sanitizeErrorResponse,
  buildPaymentRejectedError,
  resolveMaxCostPerCall,
} from "./validation";

const DEFAULT_API_URL = "https://blockrun.ai/api";
const DEFAULT_TIMEOUT = 60_000;

export class SearchClient {
  private _account?: Account;
  private get account(): Account { return requireWallet(this._account); }
  private apiAuth?: ApiKeyAuth;
  /** Active billing mode. */
  get authMode(): "api-key" | "wallet" { return this.apiAuth ? "api-key" : "wallet"; }
  private _privateKey?: `0x${string}`;
  private get privateKey(): `0x${string}` { return requireWallet(this._privateKey); }
  private apiUrl: string;
  private timeout: number;

  /** `maxCostPerCall` in USDC micro-units; undefined = no limit. */
  private maxAmount?: bigint;

  constructor(options: SearchClientOptions = {}) {
    this.maxAmount = resolveMaxCostPerCall(options.maxCostPerCall);
    this.apiAuth = resolveApiKeyAuth(options);
    if (!this.apiAuth) {
      const envKey =
        typeof process !== "undefined" && process.env
          ? process.env.BLOCKRUN_WALLET_KEY || process.env.BASE_CHAIN_WALLET_KEY
          : undefined;
      const privateKey = options.privateKey || envKey;

      if (!privateKey) {
        throw new Error(
          "Private key required. Pass privateKey in options or set BLOCKRUN_WALLET_KEY environment variable."
        );
      }

      validatePrivateKey(privateKey);
      this._privateKey = privateKey as `0x${string}`;
      this._account = privateKeyToAccount(privateKey as `0x${string}`);
    }

    const apiUrl = this.apiAuth?.apiUrl || options.apiUrl || DEFAULT_API_URL;
    validateApiUrl(apiUrl);
    this.apiUrl = apiUrl.replace(/\/$/, "");

    this.timeout = options.timeout || DEFAULT_TIMEOUT;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!query || query.length > 1000) {
      throw new Error("query must be 1-1000 characters");
    }
    const maxResults = options?.maxResults ?? 10;
    if (maxResults < 1 || maxResults > 50) {
      throw new Error("maxResults must be between 1 and 50");
    }

    const body: Record<string, unknown> = {
      query,
      max_results: maxResults,
    };
    if (options?.sources) body.sources = options.sources;
    if (options?.fromDate) body.from_date = options.fromDate;
    if (options?.toDate) body.to_date = options.toDate;

    return this.requestWithPayment("/v1/search", body);
  }

  private async requestWithPayment(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<SearchResult> {
    const url = `${this.apiUrl}${endpoint}`;

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (response.status === 402) {
      return this.handlePaymentAndRetry(url, body, response);
    }

    if (!response.ok) {
      let errorBody: unknown;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = { error: "Request failed" };
      }
      throw new APIError(
        `API error: ${response.status}`,
        response.status,
        sanitizeErrorResponse(errorBody)
      );
    }

    return response.json() as Promise<SearchResult>;
  }

  private async handlePaymentAndRetry(
    url: string,
    body: Record<string, unknown>,
    response: Response
  ): Promise<SearchResult> {
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      try {
        const respBody = (await response.json()) as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch {
        /* ignore */
      }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    const paymentRequired = parsePaymentRequired(paymentHeader);
    const details = extractPaymentDetails(paymentRequired);

    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: details.resource?.url || url,
        resourceDescription: details.resource?.description || "BlockRun Search",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
      }
    );

    const retry = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    });

    if (retry.status === 402) {
      throw await buildPaymentRejectedError(retry);
    }
    if (!retry.ok) {
      let errorBody: unknown;
      try {
        errorBody = await retry.json();
      } catch {
        errorBody = { error: "Request failed" };
      }
      throw new APIError(
        `API error after payment: ${retry.status}`,
        retry.status,
        sanitizeErrorResponse(errorBody)
      );
    }

    return retry.json() as Promise<SearchResult>;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    try {
      return await (this.apiAuth ? this.apiAuth.fetch.bind(this.apiAuth) : gatewayFetch)(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  getWalletAddress(): string {
    return this.account.address;
  }
}

export default SearchClient;
