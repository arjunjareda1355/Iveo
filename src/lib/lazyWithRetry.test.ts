import test from 'node:test';
import assert from 'node:assert/strict';
import { isChunkLoadError } from './lazyWithRetry.ts';

test('isChunkLoadError: identifies Vite and browser dynamic import failures', () => {
  assert.equal(
    isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://iveo.site/assets/LoginPage-abc.js')),
    true
  );
  assert.equal(
    isChunkLoadError(new Error('Importing a module script failed.')),
    true
  );
  assert.equal(
    isChunkLoadError(new Error('error loading dynamically imported module')),
    true
  );
  assert.equal(
    isChunkLoadError(new Error('Loading chunk 42 failed.')),
    true
  );
  const named = new Error('load failed');
  named.name = 'ChunkLoadError';
  assert.equal(isChunkLoadError(named), true);
});

test('isChunkLoadError: returns false for ordinary runtime errors', () => {
  assert.equal(isChunkLoadError(new Error('Cannot read properties of undefined')), false);
  assert.equal(isChunkLoadError(null), false);
});
