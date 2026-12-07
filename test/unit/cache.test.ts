import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
const testHome = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  return fs.mkdtempSync(os.tmpdir() + '/blockrun-test-');
});
vi.mock('os', async () => ({
  ...await vi.importActual<typeof import('os')>('os'),
  homedir: () => testHome,
}));
afterAll(() => fs.rmSync(testHome, { recursive: true, force: true }));
import { getCached, setCache, saveToCache, getCachedByRequest, clearCache } from '../../src/cache.js';

const CACHE_DIR = path.join(os.homedir(), '.blockrun', 'cache');
const TEST_KEY = '__test_cache_key__';

describe('Cache Module', () => {
  afterEach(() => {
    const filePath = path.join(CACHE_DIR, `${TEST_KEY}.json`);
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
  });

  describe('setCache + getCached', () => {
    it('should store and retrieve cached data', () => {
      const data = { message: 'hello' };
      setCache(TEST_KEY, data, 60000);
      const result = getCached(TEST_KEY);
      expect(result).toEqual(data);
    });

    it('should return null for non-existent key', () => {
      expect(getCached('nonexistent_key_xyz')).toBeNull();
    });

    it('should not cache when ttl is 0', () => {
      setCache(TEST_KEY, { data: 'test' }, 0);
      expect(getCached(TEST_KEY)).toBeNull();
    });
  });

  describe('saveToCache + getCachedByRequest', () => {
    it('should cache X/Twitter requests', () => {
      const endpoint = '/v1/surf/trending';
      const body = { query: 'test' };
      const response = { trends: ['ai'] };

      saveToCache(endpoint, body, response);
      const result = getCachedByRequest(endpoint, body);
      expect(result).toEqual(response);
    });

    it('should not cache chat requests', () => {
      const endpoint = '/v1/chat/completions';
      const body = { model: 'openai/gpt-5.4', messages: [] };

      saveToCache(endpoint, body, { choices: [] });
      const result = getCachedByRequest(endpoint, body);
      expect(result).toBeNull();
    });

    it('should not cache image requests', () => {
      const endpoint = '/v1/images/generations';
      saveToCache(endpoint, {}, { images: [] });
      expect(getCachedByRequest(endpoint, {})).toBeNull();
    });

    it('should not collide for bodies that differ only in nested values', () => {
      const endpoint = '/v1/search';
      saveToCache(endpoint, { query: { q: 'apples' } }, { r: 'apples' });
      expect(getCachedByRequest(endpoint, { query: { q: 'oranges' } })).toBeNull();
      expect(getCachedByRequest(endpoint, { query: { q: 'apples' } })).toEqual({ r: 'apples' });
    });

    it('should produce the same key regardless of key order', () => {
      const endpoint = '/v1/search';
      saveToCache(endpoint, { a: 1, nested: { x: 1, y: 2 } }, { ok: true });
      expect(getCachedByRequest(endpoint, { nested: { y: 2, x: 1 }, a: 1 })).toEqual({ ok: true });
    });
  });

  describe('clearCache', () => {
    it('should remove cached entries', () => {
      setCache(TEST_KEY, { data: 'test' }, 60000);
      expect(getCached(TEST_KEY)).not.toBeNull();
      clearCache();
      expect(getCached(TEST_KEY)).toBeNull();
    });

    it('should return 0 when cache is empty', () => {
      clearCache();
      const count = clearCache();
      expect(count).toBe(0);
    });
  });
});
