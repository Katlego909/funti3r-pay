import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUniqueViolation } from './errors.js';

test('Postgres refusing a duplicate on a unique index is a unique violation', () => {
  assert.equal(isUniqueViolation(Object.assign(new Error('duplicate key value'), { code: '23505' })), true);
});

test('any other error, or something that is not an error object, is not', () => {
  for (const err of [Object.assign(new Error('fk'), { code: '23503' }), new Error('plain'), { code: 23505 }, null, undefined, '23505']) {
    assert.equal(isUniqueViolation(err), false);
  }
});
