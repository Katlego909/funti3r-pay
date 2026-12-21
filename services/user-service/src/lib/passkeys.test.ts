import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanLabel, findCredential, toBase64Url } from './passkeys.js';

const idA = Buffer.from('credential-a').toString('base64');
const idB = Buffer.from('credential-b').toString('base64');

test('a stored passkey id is compared in the browser\'s base64url form', () => {
  assert.equal(toBase64Url(Buffer.from([251, 255, 254]).toString('base64')), '-__-');
});

test('the passkey the browser answered with is picked out of the account\'s several', () => {
  const rows = [{ credential_id: idA, n: 1 }, { credential_id: idB, n: 2 }];
  assert.equal(findCredential(rows, toBase64Url(idB))?.n, 2);
  assert.equal(findCredential(rows, toBase64Url(idA))?.n, 1);
});

test('a passkey that is not the account\'s, or a malformed id, matches nothing', () => {
  const rows = [{ credential_id: idA }];
  assert.equal(findCredential(rows, toBase64Url(idB)), undefined);
  assert.equal(findCredential(rows, undefined), undefined);
  assert.equal(findCredential(rows, 42), undefined);
});

test('a passkey name is tidied and capped, and empty means none', () => {
  assert.equal(cleanLabel('  Work   laptop \n'), 'Work laptop');
  assert.equal(cleanLabel('x'.repeat(100))?.length, 60);
  assert.equal(cleanLabel('   '), null);
  assert.equal(cleanLabel(undefined), null);
  assert.equal(cleanLabel({}), null);
});
