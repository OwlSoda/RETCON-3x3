import type { IncomingMessage, ServerResponse } from 'node:http';

export interface ImageSearchHandlerOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export function createImageSearchHandler(
  options?: ImageSearchHandlerOptions
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
