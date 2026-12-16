// Checks what `npm pack` would publish: only the built files, no source maps, the MIT license.
import { execFileSync } from 'node:child_process';

const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { encoding: 'utf8' }));
const files = pack.files.map((f) => f.path).sort();
const problems = [];

for (const needed of [
  'LICENSE',
  'README.md',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
  'dist/reporter.js',
  'dist/reporter.cjs',
  'dist/reporter.d.ts',
  'schema/testdino-sentry.v1.schema.json',
]) {
  if (!files.includes(needed)) problems.push(`missing ${needed}`);
}
for (const f of files) {
  if (f.endsWith('.map')) problems.push(`source map in package: ${f}`);
  if (!/^(dist|schema)\//.test(f) && !['LICENSE', 'README.md', 'package.json'].includes(f))
    problems.push(`unexpected file: ${f}`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`package ok: ${files.length} files, ${(pack.unpackedSize / 1024).toFixed(1)} kB unpacked`);
