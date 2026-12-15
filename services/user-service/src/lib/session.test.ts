import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = 'j'.repeat(40);

const { isNativeClient, presentedRefreshToken } = await import('./session.js');

const req = (opts: { client?: string; cookie?: unknown; body?: unknown }) =>
  ({ headers: { 'x-client': opts.client }, cookies: { refresh_token: opts.cookie }, body: opts.body }) as never;

test('only a request that says it is native counts as native', () => {
  assert.equal(isNativeClient(req({ client: 'native' })), true);
  assert.equal(isNativeClient(req({})), false);
  assert.equal(isNativeClient(req({ client: 'web' })), false);
});

test('the browser cookie is the refresh token, for any client', () => {
  assert.equal(presentedRefreshToken(req({ cookie: 'abc' })), 'abc');
  assert.equal(presentedRefreshToken(req({ client: 'native', cookie: 'abc', body: { refreshToken: 'xyz' } })), 'abc');
});

test('a native app presents the refresh token in the body', () => {
  assert.equal(presentedRefreshToken(req({ client: 'native', body: { refreshToken: 'xyz' } })), 'xyz');
});

test('a body token is ignored unless the client is native', () => {
  assert.equal(presentedRefreshToken(req({ body: { refreshToken: 'xyz' } })), undefined);
});

test('an empty or non-string token is no token', () => {
  assert.equal(presentedRefreshToken(req({ client: 'native', body: { refreshToken: '' } })), undefined);
  assert.equal(presentedRefreshToken(req({ client: 'native', body: { refreshToken: 42 } })), undefined);
  assert.equal(presentedRefreshToken(req({ client: 'native' })), undefined);
  assert.equal(presentedRefreshToken(req({ cookie: 123 })), undefined);
});
