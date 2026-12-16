import { defineConfig } from 'tsup';

// No source maps: the published package is the source, and the repo is public.
export default defineConfig({
  entry: { index: 'src/index.ts', reporter: 'src/reporter.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  splitting: false,
  sourcemap: false,
  clean: true,
  minify: false,
  target: 'es2022',
  outDir: 'dist',
  tsconfig: 'tsconfig.build.json',
  external: ['@playwright/test'],
});
