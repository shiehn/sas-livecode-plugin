import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['index.ts'],
  // Dual CJS + ESM so the package.json `exports` map resolves for both the
  // app's tsc/jest (require → dist/index.js) and bundlers (import → index.mjs).
  format: ['cjs', 'esm'],
  // Emit declarations so the host's tsc can type `@signalsandsorcery/livecode-generator`.
  dts: true,
  sourcemap: true,
  clean: true,
  // Peer deps — provided by the host, never bundled. CodeMirror packages are
  // deliberately BUNDLED into dist (tsup auto-externalizes `dependencies`, so
  // force them in via noExternal) — the host ships no editor and production
  // packaging must not depend on the plugin's nested node_modules.
  external: ['react', 'react-dom', '@signalsandsorcery/plugin-sdk'],
  noExternal: [/^@codemirror\//, /^@lezer\//, /^style-mod$/, /^w3c-keyname$/, /^crelt$/],
});
