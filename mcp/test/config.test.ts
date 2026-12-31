import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readConfig } from '../src/config.ts';

describe('readConfig', () => {
  it('accepts an https URL and a spro_ key', () => {
    assert.deepEqual(
      readConfig({ SPLITPRO_URL: 'https://split.example.com/', SPLITPRO_API_KEY: ' spro_abc ' }),
      { baseUrl: 'https://split.example.com', apiKey: 'spro_abc' },
    );
  });

  it('allows plain http only for localhost', () => {
    assert.equal(
      readConfig({ SPLITPRO_URL: 'http://localhost:3000', SPLITPRO_API_KEY: 'spro_abc' }).baseUrl,
      'http://localhost:3000',
    );
    assert.throws(
      () => readConfig({ SPLITPRO_URL: 'http://split.example.com', SPLITPRO_API_KEY: 'spro_abc' }),
      /https/,
    );
  });

  it('explains missing or malformed settings', () => {
    assert.throws(() => readConfig({ SPLITPRO_API_KEY: 'spro_abc' }), /SPLITPRO_URL/);
    assert.throws(() => readConfig({ SPLITPRO_URL: 'https://x.example' }), /SPLITPRO_API_KEY/);
    assert.throws(
      () => readConfig({ SPLITPRO_URL: 'https://x.example', SPLITPRO_API_KEY: 'sk-123' }),
      /does not look like/,
    );
  });
});
