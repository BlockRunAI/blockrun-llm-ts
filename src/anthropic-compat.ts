import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth, type ApiKeyOptions } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
import { privateKeyToAccount } from 'viem/accounts';
import type { Account } from 'viem/accounts';
import {
  createPaymentPayload,
  parsePaymentRequired,
  extractPaymentDetails,
} from './x402.js';
import { getOrCreateWallet } from './wallet.js';
import { validatePrivateKey, validateApiUrl, validateResourceUrl, buildPaymentRejectedError, resolveMaxCostPerCall } from './validation.js';
import { DEFAULT_TIMEOUT } from './client.js';
import type { SpendLimitOptions } from './types.js';

// ======================================================================
// Types
// ======================================================================

export interface BlockRunAnthropicOptions extends ApiKeyOptions, SpendLimitOptions {
  privateKey?: `0x${string}` | string;
  apiUrl?: string;
  timeout?: number;
}

// ======================================================================
// AnthropicClient
// ======================================================================

export class AnthropicClient {
  private _client: import('@anthropic-ai/sdk').default | null = null;
  private _clientPromise: Promise<import('@anthropic-ai/sdk').default> | null =
    null;
  private apiAuth?: ApiKeyAuth;
  get authMode(): "api-key" | "wallet" { return this.apiAuth ? "api-key" : "wallet"; }
  private walletKey?: `0x${string}`;
  private get _privateKey(): `0x${string}` { return requireWallet(this.walletKey); }
  private walletAccount?: Account;
  private get _account(): Account { return requireWallet(this.walletAccount); }
  private _apiUrl: string;
  private _timeout: number;
  /** `maxCostPerCall` in USDC micro-units; undefined = no limit. */
  private maxAmount?: bigint;

  constructor(options: BlockRunAnthropicOptions = {}) {
    this.maxAmount = resolveMaxCostPerCall(options.maxCostPerCall);
    this.apiAuth = resolveApiKeyAuth(options);
    if (!this.apiAuth) {
      const key = options.privateKey ?? getOrCreateWallet().privateKey;
      validatePrivateKey(key);
      this.walletKey = key as `0x${string}`;
      this.walletAccount = privateKeyToAccount(this.walletKey);
    }
    const apiUrl = this.apiAuth?.apiUrl ?? options.apiUrl ?? 'https://blockrun.ai/api';
    validateApiUrl(apiUrl);
    this._apiUrl = apiUrl.replace(/\/$/, '');
    this._timeout = options.timeout ?? DEFAULT_TIMEOUT;
  }

  private async _getClient(): Promise<import('@anthropic-ai/sdk').default> {
    if (this._client) return this._client;
    if (this._clientPromise) return this._clientPromise;

    this._clientPromise = (async () => {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      this._client = new Anthropic({
        baseURL: this._apiUrl,
        apiKey: 'blockrun',
        fetch: this._x402Fetch.bind(this),
        // Never let the Anthropic SDK retry. It retries 408/409/429/5xx and
        // connection errors by calling this fetch again, which in wallet mode
        // runs the whole x402 flow and signs a NEW payment each time (three
        // payments for one call at the default maxRetries of 2); in account
        // mode the POST itself may already be billed.
        maxRetries: 0,
      });
      return this._client;
    })();

    return this._clientPromise;
  }

  private async _x402Fetch(
    input: string | Request | URL,
    init?: RequestInit
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this._timeout);
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const onAbort = () => controller.abort(callerSignal?.reason);
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    if (callerSignal?.aborted) onAbort();

    try {
      const mergedInit = { ...init, signal: controller.signal };
      if (this.apiAuth) return await this.apiAuth.fetch(input, mergedInit, false);
      let response = await gatewayFetch(input, mergedInit);

      if (response.status === 402) {
        let paymentHeader = response.headers.get('payment-required');

        if (!paymentHeader) {
          try {
            const respBody = (await response.json()) as Record<
              string,
              unknown
            >;
            if (respBody.x402 || respBody.accepts) {
              paymentHeader = btoa(JSON.stringify(respBody));
            }
          } catch {
            // ignore parse errors
          }
        }

        if (!paymentHeader) {
          throw new Error('402 response but no payment requirements found');
        }

        const paymentRequired = parsePaymentRequired(paymentHeader);
        const details = extractPaymentDetails(paymentRequired);

        const extensions = (
          paymentRequired as unknown as Record<string, unknown>
        ).extensions as Record<string, unknown> | undefined;

        const paymentPayload = await createPaymentPayload(
          this._privateKey,
          this._account.address,
          details.recipient,
          details.amount,
          details.network || 'eip155:8453',
          {
            resourceUrl: validateResourceUrl(
              details.resource?.url ||
                `${this._apiUrl}/v1/messages`,
              this._apiUrl
            ),
            resourceDescription:
              details.resource?.description || 'BlockRun AI API call',
            maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
            maxAmount: this.maxAmount,
            extra: details.extra,
            asset: details.asset,
            extensions,
          }
        );

        const newHeaders = new Headers(init?.headers);
        newHeaders.set('PAYMENT-SIGNATURE', paymentPayload);

        response = await gatewayFetch(input, {
          ...init,
          headers: newHeaders,
          signal: controller.signal,
        });

        if (response.status === 402) {
          throw await buildPaymentRejectedError(response);
        }
      }

      return response;
    } finally {
      callerSignal?.removeEventListener('abort', onAbort);
      clearTimeout(timeoutId);
    }
  }

  get messages(): import('@anthropic-ai/sdk').default['messages'] {
    const handler: ProxyHandler<object> = {
      get: (_target, prop) => {
        return async (...args: unknown[]) => {
          const client = await this._getClient();
          const messages = client.messages as unknown as Record<
            string,
            (...a: unknown[]) => unknown
          >;
          return messages[prop as string](...args);
        };
      },
    };
    return new Proxy({}, handler) as import('@anthropic-ai/sdk').default['messages'];
  }

  getWalletAddress(): string {
    return this._account.address;
  }
}

export default AnthropicClient;
