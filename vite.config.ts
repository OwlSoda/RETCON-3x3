import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createImageSearchHandler } from './server/imageSearch.mjs';

function imageSearchMiddlewarePlugin(env: Record<string, string>): Plugin {
  const mergedEnv = { ...process.env, ...env };
  const handleImageSearch = createImageSearchHandler({ env: mergedEnv });

  const attachMiddleware = (middlewares: {
    use: (
      fn: (
        req: import('node:http').IncomingMessage,
        res: import('node:http').ServerResponse,
        next: (err?: unknown) => void
      ) => void
    ) => void;
  }) => {
    middlewares.use((req, res, next) => {
      if (!req.url || !req.url.startsWith('/api/image-search')) {
        next();
        return;
      }
      handleImageSearch(req, res)
        .then((handled) => {
          if (!handled) next();
        })
        .catch(next);
    });
  };

  return {
    name: 'retcon-image-search-api',
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
  };
}

export default defineConfig(({ mode }) => {
  const allEnv = loadEnv(mode, '.', '');
  const rawAllowedHosts = allEnv.VITE_ALLOWED_HOSTS?.trim();
  const allowedHosts =
    rawAllowedHosts === 'true'
      ? true
      : rawAllowedHosts
        ? rawAllowedHosts
            .split(',')
            .map((host) => host.trim())
            .filter(Boolean)
        : undefined;

  return {
    plugins: [react(), imageSearchMiddlewarePlugin(allEnv)],
    server: {
      port: 3000,
      host: true,
      ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    },
  };
});
