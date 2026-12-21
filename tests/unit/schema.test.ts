import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import type { Request, Response } from '@playwright/test';
import {
  MAX_PAGE_ERRORS,
  MAX_PAGE_ERROR_LENGTH,
  MAX_PAGE_TRACES,
  MAX_PATH_LENGTH,
  MAX_RECORDED_CALLS,
  MAX_UNTRACED,
  SentryCallRecorder,
} from '../../src/index.js';

const root = join(__dirname, '../../schema');
const schema = JSON.parse(readFileSync(join(root, 'testdino-sentry.v1.schema.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true }).compile(schema);
const examples = (kind: string) =>
  readdirSync(join(root, 'examples', kind)).map((f) => ({
    name: f,
    data: JSON.parse(readFileSync(join(root, 'examples', kind, f), 'utf8')) as unknown,
  }));

describe('note schema', () => {
  it.each(examples('valid'))('accepts $name', ({ data }) => {
    expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  });

  it.each(examples('invalid'))('rejects $name', ({ data }) => {
    expect(validate(data)).toBe(false);
  });

  // Bug caught: the recorder and the schema drifting apart, so a reader that enforces the schema drops real notes.
  it('states the same limits the recorder keeps to', () => {
    expect(schema.properties.calls.maxItems).toBe(MAX_RECORDED_CALLS);
    expect(schema.properties.pageTraces.maxItems).toBe(MAX_PAGE_TRACES);
    expect(schema.properties.untraced.maxItems).toBe(MAX_UNTRACED);
    expect(schema.properties.pageErrors.maxItems).toBe(MAX_PAGE_ERRORS);
    expect(schema.properties.pageErrors.items.maxLength).toBe(MAX_PAGE_ERROR_LENGTH);
    expect(schema.$defs.path.maxLength).toBe(MAX_PATH_LENGTH);
  });

  it('accepts what the recorder writes for traced, unanswered and untraced calls', () => {
    const recorder = new SentryCallRecorder();
    const request = (url: string, headers: Record<string, string>, resourceType = 'fetch') =>
      ({
        url: () => url,
        method: () => 'GET',
        headers: () => headers,
        postDataBuffer: () => null,
        resourceType: () => resourceType,
      }) as unknown as Request;
    const respond = (req: Request, status: number) =>
      recorder.onResponse({ request: () => req, status: () => status } as unknown as Response);

    const traced = request(`https://app.test/api/${'x'.repeat(600)}?q=1`, {
      'sentry-trace': 'cacb49bcc1564b0ea79085ce83ec6e93-b7ad6b7169203331-1',
    });
    recorder.onRequest(traced);
    respond(traced, 500);
    recorder.onRequest(
      request('https://app.test/api/slow', { 'sentry-trace': 'cacb49bcc1564b0ea79085ce83ec6e93-b7ad6b7169203331' })
    );
    const untraced = request('https://app.test/api/orders', {});
    recorder.onRequest(untraced);
    respond(untraced, 503);

    const note = recorder.note();
    expect(note.calls).toHaveLength(2);
    expect(note.untraced).toHaveLength(1);
    expect(validate(note), JSON.stringify(validate.errors)).toBe(true);
  });
});
