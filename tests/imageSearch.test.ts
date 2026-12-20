import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSearchConfig,
  normalizeSerperResults,
  normalizeSearxngResults,
  filterByAspect,
  parseResolution,
  createTtlCache,
  createRateLimiter,
  createImageSearchHandler,
} from '../server/imageSearch.mjs';

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body = '';
  return {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        headers[k.toLowerCase()] = v;
      }
    },
    end(chunk = '') {
      body += chunk;
    },
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    json() {
      return JSON.parse(body);
    },
  };
}

describe('resolveSearchConfig', () => {
  it('auto-selects serper when SERPER_API_KEY is set and falls back to searxng', () => {
    const serper = resolveSearchConfig({ SERPER_API_KEY: 'test-key' });
    assert.equal(serper.enabled, true);
    assert.equal(serper.provider, 'serper');

    const searxng = resolveSearchConfig({ SEARXNG_URL: 'http://searxng:8080/' });
    assert.equal(searxng.enabled, true);
    assert.equal(searxng.provider, 'searxng');
    assert.equal(searxng.searxngUrl, 'http://searxng:8080');

    const disabled = resolveSearchConfig({});
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.provider, null);
  });

  it('respects explicit IMAGE_SEARCH_PROVIDER override', () => {
    const config = resolveSearchConfig({
      IMAGE_SEARCH_PROVIDER: 'searxng',
      SERPER_API_KEY: 'key',
      SEARXNG_URL: 'http://localhost:8080',
    });
    assert.equal(config.enabled, true);
    assert.equal(config.provider, 'searxng');
  });
});

describe('provider result normalizers & aspect filtering', () => {
  it('normalizes Serper responses, deduplicates URLs, and drops unsafe schemes', () => {
    const results = normalizeSerperResults({
      images: [
        {
          title: 'Dune Poster',
          imageUrl: 'https://cdn.example.com/dune.jpg',
          thumbnailUrl: 'https://cdn.example.com/dune-thumb.jpg',
          imageWidth: 1000,
          imageHeight: 1500,
          domain: 'www.example.com',
          link: 'https://www.example.com/dune',
        },
        {
          title: 'Duplicate Dune Poster',
          imageUrl: 'https://cdn.example.com/dune.jpg',
        },
        {
          title: 'XSS payload',
          imageUrl: 'javascript:alert(1)',
        },
        {
          title: 'Protocol-relative image',
          imageUrl: '//images.example.org/photo.png',
        },
      ],
    });

    assert.equal(results.length, 2);
    assert.equal(results[0].title, 'Dune Poster');
    assert.equal(results[0].width, 1000);
    assert.equal(results[0].height, 1500);
    assert.equal(results[0].sourceDomain, 'example.com');
    assert.equal(results[1].imageUrl, 'https://images.example.org/photo.png');
    assert.equal(results[1].thumbnailUrl, 'https://images.example.org/photo.png');
  });

  it('normalizes SearXNG responses and parses resolution strings', () => {
    assert.deepEqual(parseResolution('1920 x 1080'), { width: 1920, height: 1080 });
    assert.deepEqual(parseResolution('invalid'), {});

    const results = normalizeSearxngResults({
      results: [
        {
          title: 'Brutalist Concrete',
          img_src: 'https://arch.example.net/concrete.webp',
          thumbnail_src: 'https://arch.example.net/concrete-sm.webp',
          url: 'https://www.arch.example.net/gallery/1',
          resolution: '1600x900',
        },
        {
          title: 'Local file attempt',
          img_src: 'file:///etc/passwd',
        },
      ],
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].width, 1600);
    assert.equal(results[0].height, 900);
    assert.equal(results[0].sourceDomain, 'arch.example.net');
  });

  it('filters results by square, tall, and wide aspect ratios', () => {
    const items = [
      { id: '1', title: 'Square', imageUrl: 'https://a.test/1.jpg', thumbnailUrl: 'https://a.test/1.jpg', width: 1000, height: 1000 },
      { id: '2', title: 'Tall', imageUrl: 'https://a.test/2.jpg', thumbnailUrl: 'https://a.test/2.jpg', width: 800, height: 1200 },
      { id: '3', title: 'Wide', imageUrl: 'https://a.test/3.jpg', thumbnailUrl: 'https://a.test/3.jpg', width: 1920, height: 1080 },
    ];

    assert.deepEqual(filterByAspect(items, 'square').map((i) => i.id), ['1']);
    assert.deepEqual(filterByAspect(items, 'tall').map((i) => i.id), ['2']);
    assert.deepEqual(filterByAspect(items, 'wide').map((i) => i.id), ['3']);
    assert.equal(filterByAspect(items, 'any').length, 3);
  });
});

describe('cache, rate limiter, and HTTP handler', () => {
  it('expires cached entries after TTL and evicts oldest entry past maxEntries', () => {
    const cache = createTtlCache({ maxEntries: 2, ttlMs: 1000 });
    cache.set('a', 1, 100);
    cache.set('b', 2, 100);
    cache.set('c', 3, 100);

    assert.equal(cache.get('a', 200), undefined);
    assert.equal(cache.get('b', 200), 2);
    assert.equal(cache.get('c', 1200), undefined);
  });

  it('enforces per-IP rate limits cleanly', () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 1000 });
    assert.equal(limiter.check('1.2.3.4', 100).allowed, true);
    assert.equal(limiter.check('1.2.3.4', 200).allowed, true);
    assert.equal(limiter.check('1.2.3.4', 300).allowed, false);
    assert.equal(limiter.check('1.2.3.4', 1200).allowed, true);
  });

  it('handles status, validation, caching, and rate limiting via HTTP handler', async () => {
    let upstreamCalls = 0;
    const mockFetch = async () => {
      upstreamCalls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            images: [
              {
                title: 'Blade Runner',
                imageUrl: 'https://cdn.example.com/br.jpg',
                thumbnailUrl: 'https://cdn.example.com/br-sm.jpg',
                imageWidth: 1000,
                imageHeight: 1500,
              },
            ],
          };
        },
      };
    };

    const handler = createImageSearchHandler({
      env: { SERPER_API_KEY: 'secret-key' },
      fetchImpl: mockFetch,
      rateLimiter: createRateLimiter({ maxRequests: 2, windowMs: 60_000 }),
    });

    // 1. Status endpoint
    const statusRes = createMockRes();
    await handler({ url: '/api/image-search/status', method: 'GET', headers: {} }, statusRes);
    assert.equal(statusRes.statusCode, 200);
    assert.deepEqual(statusRes.json(), { enabled: true, provider: 'serper' });

    // 2. Missing query returns 400
    const badRes = createMockRes();
    await handler({ url: '/api/image-search?q=', method: 'GET', headers: {} }, badRes);
    assert.equal(badRes.statusCode, 400);

    // 3. First search hits upstream, second identical query serves from cache
    const firstRes = createMockRes();
    await handler(
      { url: '/api/image-search?q=blade+runner&aspect=tall', method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.1' } },
      firstRes
    );
    assert.equal(firstRes.statusCode, 200);
    assert.equal(firstRes.json().cached, false);
    assert.equal(firstRes.json().results.length, 1);
    assert.equal(upstreamCalls, 1);

    const cachedRes = createMockRes();
    await handler(
      { url: '/api/image-search?q=blade+runner&aspect=tall', method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.1' } },
      cachedRes
    );
    assert.equal(cachedRes.statusCode, 200);
    assert.equal(cachedRes.json().cached, true);
    assert.equal(upstreamCalls, 1);
  });
});
