import { defineConfig } from 'tsup';

function platformURLFromEnvironment(): string | undefined {
  const value = process.env.YOLLA_PLATFORM_API_URL?.trim();
  if (!value) return undefined;
  const invalid = 'YOLLA_PLATFORM_API_URL must be an HTTPS base URL without credentials, a query or a fragment (HTTP loopback is allowed).';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalid);
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error(invalid);
  }
  return url.href.replace(/\/+$/, '');
}

const platformURL = platformURLFromEnvironment();

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  sourcemap: true,
  clean: true,
  target: 'es2022',
  minify: false,
  define: { __YOLLA_PLATFORM_API_URL__: platformURL === undefined ? 'undefined' : JSON.stringify(platformURL) },
  // Source maps without the embedded sources (the sources are not published).
  esbuildOptions(options) {
    options.sourcesContent = false;
  },
});
