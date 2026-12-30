// The abort listener used to be removed once the response headers arrived, so
// stream.abort() never reached the underlying fetch and the SSE body stayed
// open. Only `fetch` is faked; signing is the real EVM signer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicClient } from '../../src/anthropic-compat';
import { TEST_PRIVATE_KEY, buildPaymentRequiredResponse } from '../helpers/testHelpers';

let fetchSignal: AbortSignal | undefined;

beforeEach(() => {
  vi.stubEnv('BLOCKRUN_API_KEY', '');
  fetchSignal = undefined;
  vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (!new Headers(init?.headers).get('PAYMENT-SIGNATURE')) {
      return new Response('{}', { status: 402, headers: { 'payment-required': buildPaymentRequiredResponse() } });
    }
    fetchSignal = init?.signal ?? undefined;
    // A stream that stays open until the request is aborted, like a real SSE body.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ping\ndata: {"type":"ping"}\n\n'));
        fetchSignal?.addEventListener('abort', () => controller.error(fetchSignal?.reason), { once: true });
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const params = { model: 'anthropic/claude-sonnet-4.6', max_tokens: 16, messages: [{ role: 'user' as const, content: 'hi' }] };

describe('AnthropicClient: aborting after the headers arrive', () => {
  it('stream.abort() aborts the underlying request', async () => {
    const client = new AnthropicClient({ privateKey: TEST_PRIVATE_KEY });
    const stream = client.messages.stream(params);
    const done = stream.done().catch(() => {});
    await stream.withResponse();
    stream.abort();
    expect(fetchSignal?.aborted).toBe(true);
    await done;
  });

  it('a caller signal aborted mid-stream aborts the underlying request', async () => {
    const client = new AnthropicClient({ privateKey: TEST_PRIVATE_KEY });
    const caller = new AbortController();
    await client.messages.create({ ...params, stream: true }, { signal: caller.signal });
    caller.abort();
    expect(fetchSignal?.aborted).toBe(true);
  });
});
