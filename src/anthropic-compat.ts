import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth, type ApiKeyOptions } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
import Anthropic from '@anthropic-ai/sdk';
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
  private _client: Anthropic;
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
      let response = this.apiAuth
        ? await this.apiAuth.fetch(input, mergedInit, false)
        : await gatewayFetch(input, mergedInit);

      if (!this.apiAuth && response.status === 402) {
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

      // The abort listener stays on: the body is still being read, and this is
      // how stream.abort() and the caller's signal reach it.
      return response;
    } catch (error) {
      callerSignal?.removeEventListener('abort', onAbort);
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  get messages(): Anthropic['messages'] {
    return this._client.messages;
  }

  getWalletAddress(): string {
    return this._account.address;
  }
}

export default AnthropicClient;
