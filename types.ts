
export type PositionUnit = 'percent' | 'px';

export interface TileData {
  id: number;
  imageUrl: string | null;
  isLoading: boolean;
  scale: number;
  positionX: number;
  positionY: number;
  positionUnit?: PositionUnit;
}

export type ExportFormat = 'png' | 'jpeg' | 'webp';

export type NamingScheme = 'DEFAULT' | 'TIMESTAMP' | 'MINIMAL' | 'CHRONO';

export interface ExportConfig {
  format: ExportFormat;
  quality: number;
  namingScheme: NamingScheme;
}

export type ImageSearchAspect = 'any' | 'square' | 'tall' | 'wide';

export type ImageSearchSafeMode = 'moderate' | 'strict' | 'off';

export interface ImageSearchResult {
  id: string;
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  width?: number;
  height?: number;
  sourceDomain?: string;
  sourcePageUrl?: string;
}

export interface ImageSearchResponse {
  provider: string;
  query: string;
  page: number;
  hasMore: boolean;
  cached?: boolean;
  results: ImageSearchResult[];
}

export interface ImageSearchStatus {
  enabled: boolean;
  provider: string | null;
}
