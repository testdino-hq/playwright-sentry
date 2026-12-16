// Playwright loads a reporter by package name, so link this package into node_modules under its own name.
// Specs and the reporter then load the built files through the same exports map a user's install would.
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scope = join(root, 'node_modules/@testdino');
mkdirSync(scope, { recursive: true });
if (!existsSync(join(scope, 'playwright-sentry'))) symlinkSync(root, join(scope, 'playwright-sentry'), 'dir');
