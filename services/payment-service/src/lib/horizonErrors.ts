/** Reading what Horizon (an HTTP service) answered when a request failed. Pure, so it needs no network to test. */

export interface ResultCodes { transaction?: string; operations?: string[] }

/** The HTTP status a failed Horizon request was answered with; undefined when it never got an answer (network, timeout). */
export function httpStatusOf(err: unknown): number | undefined {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/** The result codes Horizon attached to a rejected transaction, if it sent any. */
export function horizonResultCodes(err: unknown): ResultCodes {
  const body = (err as { response?: { data?: { extras?: { result_codes?: ResultCodes } } } } | null)?.response?.data;
  return body?.extras?.result_codes ?? {};
}
