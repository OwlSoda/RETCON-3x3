/**
 * Pluggable image search proxy core for RETCON 3x3.
 * Supports Serper.dev (Google Images) and self-hosted SearXNG behind one normalized API.
 * Zero external runtime dependencies (Node.js 22+ built-ins only).
 */

export const VALID_ASPECTS = new Set(['any', 'square', 'tall', 'wide']);
export const VALID_SAFE_MODES = new Set(['moderate', 'strict', 'off']);
export const MAX_QUERY_LENGTH = 200;
export const MAX_PAGE = 10;
export const DEFAULT_TIMEOUT_MS = 8000;

/**
 * Checks whether a URL is a valid public HTTP/HTTPS image URL (blocks unsafe schemes).
 */
export function normalizeExternalHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts a clean hostname (without leading www.) from a URL for display.
 */
export function extractDomain(rawUrl) {
  const normalized = normalizeExternalHttpUrl(rawUrl);
  if (!normalized) return undefined;
  try {
    return new URL(normalized).hostname.replace(/^www\./i, '');
  } catch {
    return undefined;
  }
}

/**
 * Parses numeric resolution strings like "1920x1080" or "1200 x 1800".
 */
export function parseResolution(resolution) {
  if (!resolution || typeof resolution !== 'string') return {};
  const match = resolution.match(/(\d+)\s*[x×]\s*(\d+)/i);
  if (!match) return {};
  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {};
  }
  return { width, height };
}

/**
 * Resolves the active search provider from environment variables.
 */
export function resolveSearchConfig(env = process.env) {
  const requested = String(env.IMAGE_SEARCH_PROVIDER || 'auto').trim().toLowerCase();
  const serperApiKey = String(env.SERPER_API_KEY || '').trim();
  const searxngUrl = String(env.SEARXNG_URL || '').trim().replace(/\/+$/, '');

  if (requested === 'serper') {
    return serperApiKey
      ? { enabled: true, provider: 'serper', serperApiKey, searxngUrl: '' }
      : { enabled: false, provider: null, serperApiKey: '', searxngUrl: '' };
  }

  if (requested === 'searxng') {
    return searxngUrl
      ? { enabled: true, provider: 'searxng', serperApiKey: '', searxngUrl }
      : { enabled: false, provider: null, serperApiKey: '', searxngUrl: '' };
  }

  // Auto mode: prefer Serper (Google Images) if key is present, otherwise SearXNG
  if (serperApiKey) {
    return { enabled: true, provider: 'serper', serperApiKey, searxngUrl };
  }
  if (searxngUrl) {
    return { enabled: true, provider: 'searxng', serperApiKey: '', searxngUrl };
  }
  return { enabled: false, provider: null, serperApiKey: '', searxngUrl: '' };
}

/**
 * Normalizes a Serper.dev /images JSON response into ImageSearchResult[].
 */
export function normalizeSerperResults(payload) {
  const rawItems = Array.isArray(payload?.images) ? payload.images : [];
  const seen = new Set();
  const results = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    const imageUrl = normalizeExternalHttpUrl(item?.imageUrl);
    if (!imageUrl || seen.has(imageUrl)) continue;
    seen.add(imageUrl);

    const thumbnailUrl = normalizeExternalHttpUrl(item?.thumbnailUrl) || imageUrl;
    const width = Number.isFinite(Number(item?.imageWidth)) && Number(item.imageWidth) > 0
      ? Number(item.imageWidth)
      : undefined;
    const height = Number.isFinite(Number(item?.imageHeight)) && Number(item.imageHeight) > 0
      ? Number(item.imageHeight)
      : undefined;
    const sourcePageUrl = normalizeExternalHttpUrl(item?.link) || undefined;
    const sourceDomain = (typeof item?.domain === 'string' && item.domain.trim())
      ? item.domain.trim().replace(/^www\./i, '')
      : extractDomain(sourcePageUrl || imageUrl);

    results.push({
      id: `serper-${i}-${imageUrl.slice(-24)}`,
      title: typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled image',
      imageUrl,
      thumbnailUrl,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(sourceDomain ? { sourceDomain } : {}),
      ...(sourcePageUrl ? { sourcePageUrl } : {}),
    });
  }

  return results;
}

/**
 * Normalizes a SearXNG JSON image search response into ImageSearchResult[].
 */
export function normalizeSearxngResults(payload) {
  const rawItems = Array.isArray(payload?.results) ? payload.results : [];
  const seen = new Set();
  const results = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    const imageUrl = normalizeExternalHttpUrl(item?.img_src);
    if (!imageUrl || seen.has(imageUrl)) continue;
    seen.add(imageUrl);

    const thumbnailUrl = normalizeExternalHttpUrl(item?.thumbnail_src) || imageUrl;
    const parsedDims = parseResolution(item?.resolution);
    const width = Number.isFinite(Number(item?.width)) && Number(item.width) > 0
      ? Number(item.width)
      : parsedDims.width;
    const height = Number.isFinite(Number(item?.height)) && Number(item.height) > 0
      ? Number(item.height)
      : parsedDims.height;
    const sourcePageUrl = normalizeExternalHttpUrl(item?.url) || undefined;
    const sourceDomain = extractDomain(sourcePageUrl || imageUrl);

    results.push({
      id: `searxng-${i}-${imageUrl.slice(-24)}`,
      title: typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled image',
      imageUrl,
      thumbnailUrl,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(sourceDomain ? { sourceDomain } : {}),
      ...(sourcePageUrl ? { sourcePageUrl } : {}),
    });
  }

  return results;
}

/**
 * Filters results by orientation aspect ratio when dimensions are available.
 * Items without dimensions are retained only when no dimension-matched items exist.
 */
export function filterByAspect(results, aspect) {
  if (!aspect || aspect === 'any') return results;

  const matched = [];
  const unknown = [];

  for (const item of results) {
    if (!item.width || !item.height) {
      unknown.push(item);
      continue;
    }
    const ratio = item.width / item.height;
    if (aspect === 'square' && ratio >= 0.85 && ratio <= 1.18) {
      matched.push(item);
    } else if (aspect === 'tall' && ratio < 0.85) {
      matched.push(item);
    } else if (aspect === 'wide' && ratio > 1.18) {
      matched.push(item);
    }
  }

  return matched.length > 0 ? matched : unknown;
}

/**
 * Simple bounded in-memory LRU TTL cache.
 */
export function createTtlCache({ maxEntries = 100, ttlMs = 10 * 60 * 1000 } = {}) {
  const store = new Map();

  return {
    get(key, now = Date.now()) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (now >= entry.expiresAt) {
        store.delete(key);
        return undefined;
      }
      // Refresh LRU position
      store.delete(key);
      store.set(key, entry);
      return entry.value;
    },
    set(key, value, now = Date.now()) {
      if (store.has(key)) store.delete(key);
      store.set(key, { value, expiresAt: now + ttlMs });
      if (store.size > maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
    },
    clear() {
      store.clear();
    },
    get size() {
      return store.size;
    },
  };
}

/**
 * Fixed-window per-IP rate limiter.
 */
export function createRateLimiter({ maxRequests = 30, windowMs = 60_000 } = {}) {
  const buckets = new Map();

  return {
    check(clientKey, now = Date.now()) {
      const key = clientKey || 'unknown';
      const existing = buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        if (buckets.size > 500) {
          for (const [k, v] of buckets.entries()) {
            if (now >= v.resetAt) buckets.delete(k);
          }
        }
        return { allowed: true, remaining: maxRequests - 1, resetAt: now + windowMs };
      }

      if (existing.count >= maxRequests) {
        return { allowed: false, remaining: 0, resetAt: existing.resetAt };
      }

      existing.count += 1;
      return { allowed: true, remaining: maxRequests - existing.count, resetAt: existing.resetAt };
    },
  };
}

/**
 * Executes an upstream image search query against the configured provider.
 */
export async function executeImageSearch({
  query,
  page = 1,
  aspect = 'any',
  safe = 'moderate',
  config = resolveSearchConfig(),
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!config.enabled || !config.provider) {
    const err = new Error('Image search is not configured on this server.');
    err.statusCode = 503;
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (config.provider === 'serper') {
      const body = {
        q: query,
        page,
        num: 24,
      };
      if (safe !== 'off') {
        body.safe = 'active';
      }

      const response = await fetchImpl('https://google.serper.dev/images', {
        method: 'POST',
        headers: {
          'X-API-KEY': config.serperApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const err = new Error(`Search provider returned HTTP ${response.status}.`);
        err.statusCode = response.status === 429 ? 429 : 502;
        throw err;
      }

      const payload = await response.json();
      const normalized = normalizeSerperResults(payload);
      const filtered = filterByAspect(normalized, aspect);
      return {
        provider: 'serper',
        query,
        page,
        hasMore: normalized.length >= 10 && page < MAX_PAGE,
        results: filtered,
      };
    }

    if (config.provider === 'searxng') {
      const safeNum = safe === 'off' ? '0' : safe === 'strict' ? '2' : '1';
      const url = new URL('/search', `${config.searxngUrl}/`);
      url.searchParams.set('q', query);
      url.searchParams.set('categories', 'images');
      url.searchParams.set('format', 'json');
      url.searchParams.set('pageno', String(page));
      url.searchParams.set('safesearch', safeNum);

      const response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'RETCON-3x3/1.2.2',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const err = new Error(`SearXNG returned HTTP ${response.status}. Ensure JSON format is enabled in settings.yml.`);
        err.statusCode = response.status === 429 ? 429 : 502;
        throw err;
      }

      const payload = await response.json();
      const normalized = normalizeSearxngResults(payload);
      const filtered = filterByAspect(normalized, aspect);
      return {
        provider: 'searxng',
        query,
        page,
        hasMore: normalized.length >= 10 && page < MAX_PAGE,
        results: filtered,
      };
    }

    const err = new Error(`Unsupported search provider: ${config.provider}`);
    err.statusCode = 500;
    throw err;
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error('Search provider timed out. Please try again.');
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Creates a reusable Node HTTP request handler for /api/image-search and /api/image-search/status.
 * Returns true if the request was handled, false otherwise.
 */
export function createImageSearchHandler({
  env = process.env,
  fetchImpl = globalThis.fetch,
  cache = createTtlCache(),
  rateLimiter = createRateLimiter(),
} = {}) {
  return async function handleImageSearch(req, res) {
    if (!req.url) return false;
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/api/image-search/status') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
      }
      const config = resolveSearchConfig(env);
      sendJson(res, 200, {
        enabled: config.enabled,
        provider: config.provider,
      });
      return true;
    }

    if (url.pathname !== '/api/image-search') {
      return false;
    }

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    const config = resolveSearchConfig(env);
    if (!config.enabled) {
      sendJson(res, 503, {
        error: 'Image search is not configured. Set SERPER_API_KEY or SEARXNG_URL on the server.',
        code: 'SEARCH_NOT_CONFIGURED',
      });
      return true;
    }

    const rawQuery = (url.searchParams.get('q') || '').trim();
    if (!rawQuery) {
      sendJson(res, 400, { error: 'Missing required search query parameter "q".' });
      return true;
    }
    if (rawQuery.length > MAX_QUERY_LENGTH) {
      sendJson(res, 400, { error: `Search query exceeds maximum length of ${MAX_QUERY_LENGTH} characters.` });
      return true;
    }

    const parsedPage = Number.parseInt(url.searchParams.get('page') || '1', 10);
    const page = Number.isFinite(parsedPage) ? Math.min(MAX_PAGE, Math.max(1, parsedPage)) : 1;

    const rawAspect = (url.searchParams.get('aspect') || 'any').toLowerCase();
    const aspect = VALID_ASPECTS.has(rawAspect) ? rawAspect : 'any';

    const rawSafe = (url.searchParams.get('safe') || 'moderate').toLowerCase();
    const safe = VALID_SAFE_MODES.has(rawSafe) ? rawSafe : 'moderate';

    const cacheKey = `${config.provider}:${rawQuery.toLowerCase()}:${page}:${aspect}:${safe}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      sendJson(res, 200, { ...cached, cached: true });
      return true;
    }

    const rate = rateLimiter.check(getClientIp(req));
    if (!rate.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000));
      sendJson(
        res,
        429,
        { error: 'Too many search requests. Please wait a moment and try again.' },
        { 'Retry-After': String(retryAfterSec) }
      );
      return true;
    }

    try {
      const data = await executeImageSearch({
        query: rawQuery,
        page,
        aspect,
        safe,
        config,
        fetchImpl,
      });
      cache.set(cacheKey, data);
      sendJson(res, 200, { ...data, cached: false });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 502;
      sendJson(res, status, {
        error: err?.message || 'Failed to fetch image search results.',
      });
    }

    return true;
  };
}
