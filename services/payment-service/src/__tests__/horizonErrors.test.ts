import { describe, it, expect } from 'vitest';
import { horizonResultCodes, httpStatusOf } from '../lib/horizonErrors.js';

describe('httpStatusOf', () => {
  it('reads the status Horizon answered with', () => {
    expect(httpStatusOf({ response: { status: 404 } })).toBe(404);
  });

  it('is undefined when the request never got an answer, or the error is not an object', () => {
    for (const err of [new Error('connect ECONNREFUSED'), { response: {} }, { response: { status: '404' } }, null, undefined, 'boom']) {
      expect(httpStatusOf(err)).toBeUndefined();
    }
  });
});

describe('horizonResultCodes', () => {
  it('reads the result codes Horizon attached to a rejected transaction', () => {
    const err = { response: { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_no_trust'] } } } } };
    expect(horizonResultCodes(err)).toEqual({ transaction: 'tx_failed', operations: ['op_no_trust'] });
  });

  it('is an empty object when there are none', () => {
    for (const err of [new Error('x'), { response: { data: {} } }, null]) expect(horizonResultCodes(err)).toEqual({});
  });
});
