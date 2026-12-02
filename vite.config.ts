import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const { version: appVersion } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string };

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const rawAllowedHosts = env.VITE_ALLOWED_HOSTS?.trim();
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
    plugins: [react()],
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    server: {
      port: 3000,
      host: true,
      ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    },
  };
});
