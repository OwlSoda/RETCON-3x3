import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Search, X, Loader2, Plus, Check, ExternalLink, Maximize2,
  ChevronLeft, ChevronRight, AlertCircle, SlidersHorizontal, Image as ImageIcon
} from 'lucide-react';
import type {
  TileData,
  ImageSearchAspect,
  ImageSearchSafeMode,
  ImageSearchResult,
  ImageSearchResponse,
  ImageSearchStatus,
} from '../types';
import { getProxiedUrl, isValidImageUrl } from '../utils/imageUtils';

interface ImageSearchModalProps {
  tiles: TileData[];
  initialTargetTileId: number | null;
  isDarkMode: boolean;
  onImportImage: (tileId: number, imageUrl: string, options?: { openCrop?: boolean }) => void;
  onClose: () => void;
}

const ASPECT_OPTIONS: { value: ImageSearchAspect; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'square', label: 'Square' },
  { value: 'tall', label: 'Tall' },
  { value: 'wide', label: 'Wide' },
];

const SAFE_OPTIONS: { value: ImageSearchSafeMode; label: string }[] = [
  { value: 'moderate', label: 'Safe: Moderate' },
  { value: 'strict', label: 'Safe: Strict' },
  { value: 'off', label: 'Safe: Off' },
];

function findFirstEmptyTileId(tiles: TileData[], afterId?: number): number {
  if (afterId !== undefined) {
    for (let offset = 1; offset <= tiles.length; offset += 1) {
      const idx = (afterId + offset) % tiles.length;
      if (!tiles[idx]?.imageUrl) return tiles[idx].id;
    }
  }
  const firstEmpty = tiles.find((t) => !t.imageUrl);
  return firstEmpty ? firstEmpty.id : 0;
}

export const ImageSearchModal: React.FC<ImageSearchModalProps> = ({
  tiles,
  initialTargetTileId,
  isDarkMode,
  onImportImage,
  onClose,
}) => {
  const isSingleSlotLaunch = initialTargetTileId !== null;
  const [targetTileId, setTargetTileId] = useState<number>(() =>
    initialTargetTileId !== null ? initialTargetTileId : findFirstEmptyTileId(tiles)
  );
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [aspect, setAspect] = useState<ImageSearchAspect>('any');
  const [safe, setSafe] = useState<ImageSearchSafeMode>('moderate');
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<ImageSearchResult[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [providerName, setProviderName] = useState<string | null>(null);
  const [status, setStatus] = useState<ImageSearchStatus | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hiddenResultIds, setHiddenResultIds] = useState<Record<string, boolean>>({});
  const [thumbProxyFallback, setThumbProxyFallback] = useState<Record<string, boolean>>({});
  const [importedSlotsByUrl, setImportedSlotsByUrl] = useState<Record<string, number>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Lightbox viewer state
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [previewUsingThumbnail, setPreviewUsingThumbnail] = useState(false);
  const [previewDims, setPreviewDims] = useState<{ width: number; height: number } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 2200);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(timer);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  // Probe server search status so users see helpful config info if unconfigured
  useEffect(() => {
    let cancelled = false;
    fetch('/api/image-search/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ImageSearchStatus | null) => {
        if (!cancelled && data) {
          setStatus(data);
          if (data.provider) setProviderName(data.provider);
        }
      })
      .catch(() => {
        // Ignore network errors on status probe; explicit search shows actionable error
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const runSearch = useCallback(
    async (
      searchQuery: string,
      targetPage: number,
      nextAspect: ImageSearchAspect,
      nextSafe: ImageSearchSafeMode,
      append: boolean
    ) => {
      const trimmed = searchQuery.trim();
      if (!trimmed) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (append) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        setSearchError(null);
        setPreviewIndex(null);
      }

      try {
        const params = new URLSearchParams({
          q: trimmed,
          page: String(targetPage),
          aspect: nextAspect,
          safe: nextSafe,
        });
        const response = await fetch(`/api/image-search?${params.toString()}`, {
          signal: controller.signal,
        });

        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload?.error || `Search failed (HTTP ${response.status}).`);
        }

        const data = payload as ImageSearchResponse;
        setProviderName(data.provider || null);
        setSubmittedQuery(trimmed);
        setPage(data.page || targetPage);
        setHasMore(Boolean(data.hasMore));

        if (append) {
          setResults((prev) => {
            const seen = new Set(prev.map((item) => item.imageUrl));
            const uniqueNext = (data.results || []).filter((item) => !seen.has(item.imageUrl));
            return [...prev, ...uniqueNext];
          });
        } else {
          setHiddenResultIds({});
          setThumbProxyFallback({});
          setResults(data.results || []);
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setSearchError(err instanceof Error ? err.message : 'Unable to search images right now.');
      } finally {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    },
    []
  );

  const visibleResults = results.filter((item) => !hiddenResultIds[item.id]);
  const activePreview = previewIndex !== null ? visibleResults[previewIndex] || null : null;

  useEffect(() => {
    setPreviewUsingThumbnail(false);
    setPreviewDims(null);
  }, [activePreview?.id]);

  // Keyboard navigation for lightbox & Escape layering
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewIndex !== null) {
          e.stopPropagation();
          setPreviewIndex(null);
          return;
        }
        onClose();
      } else if (previewIndex !== null && e.key === 'ArrowRight') {
        e.preventDefault();
        setPreviewIndex((idx) => (idx !== null && idx < visibleResults.length - 1 ? idx + 1 : idx));
      } else if (previewIndex !== null && e.key === 'ArrowLeft') {
        e.preventDefault();
        setPreviewIndex((idx) => (idx !== null && idx > 0 ? idx - 1 : idx));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewIndex, visibleResults.length, onClose]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(query, 1, aspect, safe, false);
  };

  const handleAspectChange = (nextAspect: ImageSearchAspect) => {
    setAspect(nextAspect);
    if (submittedQuery) {
      runSearch(submittedQuery, 1, nextAspect, safe, false);
    }
  };

  const handleSafeCycle = () => {
    const order: ImageSearchSafeMode[] = ['moderate', 'strict', 'off'];
    const nextSafe = order[(order.indexOf(safe) + 1) % order.length];
    setSafe(nextSafe);
    if (submittedQuery) {
      runSearch(submittedQuery, 1, aspect, nextSafe, false);
    }
  };

  const handleImportResult = (
    item: ImageSearchResult,
    options?: { openCrop?: boolean; forceThumbnail?: boolean }
  ) => {
    const chosenUrl = options?.forceThumbnail ? item.thumbnailUrl : item.imageUrl;
    const validUrl = isValidImageUrl(chosenUrl)
      ? chosenUrl
      : isValidImageUrl(item.thumbnailUrl)
        ? item.thumbnailUrl
        : null;

    if (!validUrl) {
      showToast('Image URL could not be validated.');
      return;
    }

    const slotId = targetTileId;
    onImportImage(slotId, validUrl, { openCrop: options?.openCrop });
    setImportedSlotsByUrl((prev) => ({ ...prev, [item.imageUrl]: slotId }));

    if (options?.openCrop || isSingleSlotLaunch) {
      return;
    }

    // In Quick-Fill mode, keep modal open and advance to the next empty tile
    const simulatedTiles = tiles.map((t) => (t.id === slotId ? { ...t, imageUrl: validUrl } : t));
    const nextSlot = findFirstEmptyTileId(simulatedTiles, slotId);
    setTargetTileId(nextSlot);
    showToast(`Added to Slot ${slotId + 1}`);
  };

  const surfaceClass = isDarkMode
    ? 'bg-zinc-950 border-zinc-800 text-zinc-100'
    : 'bg-white border-zinc-200 text-zinc-900';
  const mutedText = isDarkMode ? 'text-zinc-400' : 'text-zinc-500';
  const subtleBorder = isDarkMode ? 'border-zinc-800' : 'border-zinc-200';
  const chipInactive = isDarkMode
    ? 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-white hover:border-zinc-700'
    : 'border-zinc-200 bg-zinc-100 text-zinc-600 hover:text-black hover:border-zinc-300';
  const chipActive = isDarkMode
    ? 'bg-white text-black border-white'
    : 'bg-black text-white border-black';

  const activeSafeLabel = SAFE_OPTIONS.find((opt) => opt.value === safe)?.label || 'Safe: Moderate';

  const previewSourceUrl = activePreview
    ? getProxiedUrl(previewUsingThumbnail ? activePreview.thumbnailUrl : activePreview.imageUrl)
    : null;
  const previewWidth = previewDims?.width || activePreview?.width;
  const previewHeight = previewDims?.height || activePreview?.height;
  const previewOrientation =
    previewWidth && previewHeight
      ? previewWidth / previewHeight > 1.1
        ? 'Wide'
        : previewWidth / previewHeight < 0.9
          ? 'Tall'
          : 'Square'
      : null;

  return (
    <div
      data-testid="image-search-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-xl overflow-hidden select-none"
      onClick={onClose}
    >
      <div
        className={`relative w-full max-w-5xl h-[92dvh] sm:h-[88dvh] border shadow-2xl rounded-xl sm:rounded-sm flex flex-col overflow-hidden ${surfaceClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className={`flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b shrink-0 ${subtleBorder}`}>
          <div className="flex items-center gap-3 min-w-0">
            <Search className="w-4 h-4 shrink-0" />
            <h2 className="text-[11px] sm:text-[12px] font-black uppercase tracking-[0.3em] truncate">
              Image Search
            </h2>
            {providerName && (
              <span
                className={`hidden sm:inline-block px-2 py-0.5 text-[9px] font-mono font-bold uppercase rounded border ${subtleBorder} ${mutedText}`}
              >
                {providerName}
              </span>
            )}
          </div>

          {/* Mini 3x3 Target Slot Selector */}
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-2">
              <span
                data-testid="search-target-slot-label"
                className={`text-[9px] font-black uppercase tracking-widest ${mutedText}`}
              >
                Slot {targetTileId + 1}
              </span>
              <div
                data-testid="search-slot-picker"
                className={`grid grid-cols-3 gap-[2px] p-1 rounded border ${subtleBorder} ${
                  isDarkMode ? 'bg-black' : 'bg-zinc-100'
                }`}
                title="Choose target grid slot"
              >
                {tiles.map((tile) => {
                  const isTarget = tile.id === targetTileId;
                  const hasImg = Boolean(tile.imageUrl);
                  return (
                    <button
                      key={tile.id}
                      type="button"
                      data-testid={`search-slot-btn-${tile.id}`}
                      onClick={() => setTargetTileId(tile.id)}
                      title={`Target Slot ${tile.id + 1}${hasImg ? ' (filled)' : ' (empty)'}`}
                      className={`w-3.5 h-3.5 rounded-[1px] overflow-hidden transition-all ${
                        isTarget
                          ? isDarkMode
                            ? 'ring-2 ring-white scale-110 z-10'
                            : 'ring-2 ring-black scale-110 z-10'
                          : 'opacity-70 hover:opacity-100'
                      } ${
                        hasImg
                          ? isDarkMode
                            ? 'bg-zinc-600'
                            : 'bg-zinc-500'
                          : isDarkMode
                            ? 'bg-zinc-900'
                            : 'bg-white'
                      }`}
                    >
                      {tile.imageUrl && (
                        <img
                          src={getProxiedUrl(tile.imageUrl) || undefined}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover pointer-events-none"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Image Search"
              className="p-1.5 hover:rotate-90 transition-all text-zinc-500 hover:text-current"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Search Form & Filter Chips */}
        <div className={`px-4 sm:px-6 py-3.5 border-b shrink-0 space-y-3 ${subtleBorder}`}>
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div
              className={`relative flex-grow flex items-center border rounded-sm overflow-hidden transition-colors ${
                isDarkMode
                  ? 'bg-black border-zinc-800 focus-within:border-zinc-500'
                  : 'bg-zinc-50 border-zinc-200 focus-within:border-zinc-400'
              }`}
            >
              <Search className={`w-4 h-4 ml-3 shrink-0 ${mutedText}`} />
              <input
                ref={inputRef}
                data-testid="image-search-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search photos, movie posters, architecture, album art..."
                className={`w-full px-3 py-2.5 text-xs sm:text-sm bg-transparent focus:outline-none select-text ${
                  isDarkMode ? 'text-white placeholder-zinc-600' : 'text-zinc-900 placeholder-zinc-400'
                }`}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear search query"
                  className="p-2 text-zinc-500 hover:text-current"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="submit"
              data-testid="image-search-submit"
              disabled={!query.trim() || isLoading}
              className={`px-4 sm:px-6 py-2.5 text-[10px] font-black uppercase tracking-widest rounded-sm transition-all shrink-0 flex items-center gap-2 ${
                query.trim() && !isLoading
                  ? isDarkMode
                    ? 'bg-white text-black hover:bg-zinc-200'
                    : 'bg-black text-white hover:bg-zinc-800'
                  : isDarkMode
                    ? 'bg-zinc-900 text-zinc-600 cursor-not-allowed'
                    : 'bg-zinc-100 text-zinc-400 cursor-not-allowed'
              }`}
            >
              {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              <span>Search</span>
            </button>
          </form>

          {/* Orientation & SafeSearch Filter Bar */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`text-[9px] font-black uppercase tracking-widest mr-1 flex items-center gap-1 ${mutedText}`}>
                <SlidersHorizontal className="w-3 h-3" />
                Ratio
              </span>
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`search-aspect-${opt.value}`}
                  onClick={() => handleAspectChange(opt.value)}
                  className={`px-2.5 py-1 text-[9px] font-black uppercase tracking-wider border rounded-sm transition-all ${
                    aspect === opt.value ? chipActive : chipInactive
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              data-testid="search-safe-toggle"
              onClick={handleSafeCycle}
              className={`px-2.5 py-1 text-[9px] font-black uppercase tracking-wider border rounded-sm transition-all ${chipInactive}`}
              title="Click to cycle SafeSearch level"
            >
              {activeSafeLabel}
            </button>
          </div>
        </div>

        {/* Main Content Area: Either Lightbox Preview OR Results Grid */}
        <div className="relative flex-grow overflow-y-auto p-4 sm:p-6">
          {/* Transient Import Feedback Toast */}
          {toastMessage && (
            <div
              data-testid="search-toast"
              className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[140] px-4 py-2 rounded-full bg-emerald-500 text-black text-[10px] font-black uppercase tracking-widest shadow-2xl flex items-center gap-2"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{toastMessage}</span>
            </div>
          )}

          {/* Setup Notice when server has no provider configured yet */}
          {status && !status.enabled && !results.length && !isLoading && (
            <div
              data-testid="search-setup-notice"
              className={`mb-5 p-4 border rounded-sm space-y-2 text-xs ${
                isDarkMode
                  ? 'bg-zinc-900/70 border-zinc-800 text-zinc-300'
                  : 'bg-zinc-50 border-zinc-200 text-zinc-700'
              }`}
            >
              <p className="text-[10px] font-black uppercase tracking-widest">
                Search Backend Not Configured Yet
              </p>
              <p className={mutedText}>
                Configure one search provider on the server to enable live image search:
              </p>
              <ul className={`list-disc pl-5 space-y-1 font-mono text-[11px] ${mutedText}`}>
                <li>
                  <strong className={isDarkMode ? 'text-zinc-200' : 'text-zinc-900'}>Google Images (Serper.dev):</strong>{' '}
                  set <code>SERPER_API_KEY=&lt;your-key&gt;</code>
                </li>
                <li>
                  <strong className={isDarkMode ? 'text-zinc-200' : 'text-zinc-900'}>Free Self-Hosted (SearXNG):</strong>{' '}
                  run <code>docker compose -f docker-compose.yml -f docker-compose.search.yml up -d</code> or set{' '}
                  <code>SEARXNG_URL</code>
                </li>
              </ul>
            </div>
          )}

          {searchError && (
            <div
              data-testid="search-error"
              className="mb-4 p-3.5 rounded-sm border border-red-900/60 bg-red-950/60 text-red-100 text-xs flex items-center gap-3"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              <span className="flex-grow">{searchError}</span>
            </div>
          )}

          {activePreview ? (
            /* Full-Size Lightbox Viewer */
            <div
              data-testid="image-search-preview"
              className="h-full flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="search-preview-back"
                  onClick={() => setPreviewIndex(null)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest border rounded-sm transition-all ${chipInactive}`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Back to Results</span>
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={previewIndex === 0}
                    onClick={() => setPreviewIndex((i) => (i !== null && i > 0 ? i - 1 : i))}
                    className={`p-1.5 border rounded-sm transition-all ${
                      previewIndex === 0 ? 'opacity-30 cursor-not-allowed' : chipInactive
                    }`}
                    title="Previous image"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className={`text-[10px] font-mono px-1.5 ${mutedText}`}>
                    {(previewIndex ?? 0) + 1} / {visibleResults.length}
                  </span>
                  <button
                    type="button"
                    disabled={previewIndex === visibleResults.length - 1}
                    onClick={() =>
                      setPreviewIndex((i) => (i !== null && i < visibleResults.length - 1 ? i + 1 : i))
                    }
                    className={`p-1.5 border rounded-sm transition-all ${
                      previewIndex === visibleResults.length - 1 ? 'opacity-30 cursor-not-allowed' : chipInactive
                    }`}
                    title="Next image"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div
                className={`flex-grow min-h-[240px] flex items-center justify-center rounded-sm border overflow-hidden p-3 ${
                  isDarkMode ? 'bg-black border-zinc-800' : 'bg-zinc-100 border-zinc-200'
                }`}
              >
                {previewSourceUrl && (
                  <img
                    data-testid="search-preview-img"
                    src={previewSourceUrl}
                    alt={activePreview.title}
                    referrerPolicy="no-referrer"
                    crossOrigin="anonymous"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth && img.naturalHeight) {
                        setPreviewDims({ width: img.naturalWidth, height: img.naturalHeight });
                      }
                    }}
                    onError={() => {
                      if (!previewUsingThumbnail && activePreview.thumbnailUrl !== activePreview.imageUrl) {
                        setPreviewUsingThumbnail(true);
                      }
                    }}
                    className="max-h-[52dvh] max-w-full object-contain rounded-[2px] shadow-2xl"
                  />
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
                <div className="min-w-0 space-y-1">
                  <p className="text-xs sm:text-sm font-bold truncate">{activePreview.title}</p>
                  <div className={`flex items-center gap-2 flex-wrap text-[10px] font-mono ${mutedText}`}>
                    {previewWidth && previewHeight && (
                      <span>
                        {previewWidth} × {previewHeight}
                      </span>
                    )}
                    {previewOrientation && (
                      <span className={`px-1.5 py-0.5 rounded border ${subtleBorder}`}>{previewOrientation}</span>
                    )}
                    {activePreview.sourceDomain && <span>{activePreview.sourceDomain}</span>}
                    {activePreview.sourcePageUrl && (
                      <a
                        href={activePreview.sourcePageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 underline hover:text-current"
                      >
                        <span>Source</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {previewUsingThumbnail && (
                      <span className="text-amber-500">Using preview resolution (full-res blocked)</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="search-preview-import"
                    onClick={() =>
                      handleImportResult(activePreview, {
                        openCrop: false,
                        forceThumbnail: previewUsingThumbnail,
                      })
                    }
                    className={`px-4 py-2.5 text-[10px] font-black uppercase tracking-widest border rounded-sm transition-all flex items-center gap-1.5 ${chipInactive}`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Import to Slot {targetTileId + 1}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="search-preview-import-crop"
                    onClick={() =>
                      handleImportResult(activePreview, {
                        openCrop: true,
                        forceThumbnail: previewUsingThumbnail,
                      })
                    }
                    className={`px-4 py-2.5 text-[10px] font-black uppercase tracking-widest rounded-sm transition-all flex items-center gap-1.5 ${
                      isDarkMode
                        ? 'bg-white text-black hover:bg-zinc-200'
                        : 'bg-black text-white hover:bg-zinc-800'
                    }`}
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>Import &amp; Crop</span>
                  </button>
                </div>
              </div>
            </div>
          ) : isLoading ? (
            <div className="h-full min-h-[240px] flex flex-col items-center justify-center gap-4">
              <Loader2 className="w-8 h-8 animate-spin opacity-60" />
              <p className={`text-[10px] font-black uppercase tracking-widest ${mutedText}`}>
                Searching images...
              </p>
            </div>
          ) : visibleResults.length > 0 ? (
            <div className="space-y-6">
              <div
                data-testid="image-search-results"
                className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3"
              >
                {visibleResults.map((item, idx) => {
                  const importedSlot = importedSlotsByUrl[item.imageUrl];
                  const thumbSrc = thumbProxyFallback[item.id]
                    ? getProxiedUrl(item.thumbnailUrl) || item.thumbnailUrl
                    : item.thumbnailUrl;

                  return (
                    <div
                      key={item.id}
                      data-testid={`search-result-card-${idx}`}
                      className={`group relative aspect-square rounded-sm overflow-hidden border transition-all cursor-pointer ${
                        isDarkMode
                          ? 'bg-black border-zinc-800 hover:border-zinc-500'
                          : 'bg-zinc-100 border-zinc-200 hover:border-zinc-400'
                      }`}
                      onClick={() => setPreviewIndex(idx)}
                    >
                      <img
                        src={thumbSrc}
                        alt={item.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={() => {
                          if (!thumbProxyFallback[item.id]) {
                            setThumbProxyFallback((prev) => ({ ...prev, [item.id]: true }));
                          } else {
                            setHiddenResultIds((prev) => ({ ...prev, [item.id]: true }));
                          }
                        }}
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />

                      {/* Imported Slot Indicator */}
                      {importedSlot !== undefined && (
                        <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-emerald-500 text-black text-[9px] font-black uppercase tracking-wider flex items-center gap-1 shadow-lg">
                          <Check className="w-3 h-3" />
                          <span>Slot {importedSlot + 1}</span>
                        </div>
                      )}

                      {/* Quick 1-Click Import Button */}
                      <button
                        type="button"
                        data-testid={`search-result-import-${idx}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleImportResult(item);
                        }}
                        title={`Quick import into Slot ${targetTileId + 1}`}
                        className={`absolute top-2 right-2 p-2 rounded-full shadow-xl transition-all active:scale-90 ${
                          isDarkMode
                            ? 'bg-white text-black hover:bg-zinc-200'
                            : 'bg-black text-white hover:bg-zinc-800'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>

                      {/* Bottom Metadata Bar */}
                      <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/85 via-black/50 to-transparent text-white">
                        <p className="text-[10px] font-bold truncate">{item.title}</p>
                        <div className="flex items-center justify-between gap-2 text-[9px] font-mono text-zinc-300">
                          <span className="truncate">{item.sourceDomain || ''}</span>
                          {item.width && item.height && (
                            <span className="shrink-0">
                              {item.width}×{item.height}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {hasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    data-testid="search-load-more"
                    disabled={isLoadingMore}
                    onClick={() => runSearch(submittedQuery, page + 1, aspect, safe, true)}
                    className={`px-6 py-2.5 text-[10px] font-black uppercase tracking-widest border rounded-sm transition-all flex items-center gap-2 ${chipInactive}`}
                  >
                    {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isLoadingMore ? 'Loading...' : 'Load More Results'}</span>
                  </button>
                </div>
              )}
            </div>
          ) : submittedQuery && !searchError ? (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center gap-3 text-center">
              <ImageIcon className={`w-10 h-10 opacity-30 ${mutedText}`} />
              <p className="text-xs font-bold uppercase tracking-widest">No images matched "{submittedQuery}"</p>
              <p className={`text-xs ${mutedText}`}>Try broadening your query or resetting the aspect ratio filter.</p>
            </div>
          ) : (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center gap-3 text-center">
              <Search className={`w-10 h-10 opacity-25 ${mutedText}`} />
              <p className="text-[11px] font-black uppercase tracking-[0.25em]">
                Search &amp; Import Directly into Slot {targetTileId + 1}
              </p>
              <p className={`text-xs max-w-md ${mutedText}`}>
                Click any result to inspect it full-size and crop, or hit the <strong>+</strong> button to drop it straight into your 3×3 grid.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImageSearchModal;
