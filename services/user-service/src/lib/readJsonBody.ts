/** The JSON body reader for this service: capped in size, and lenient about a missing or broken body. */

import express from 'express';

const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1MB — comfortably above any real payload this service accepts
export function readJsonBody(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (req.method === 'GET' || req.method === 'DELETE' || req.method === 'HEAD') {
    req.body = {};
    return next();
  }

  let data = '';
  let bytes = 0;
  let aborted = false;
  req.on('data', (chunk: Buffer) => {
    if (aborted) return;
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      aborted = true;
      res.status(413).json({ error: 'Request body too large' });
      return; // keep draining the stream below without buffering further
    }
    data += chunk;
  });
  req.on('end', () => {
    if (aborted) return;
    try {
      req.body = data ? JSON.parse(data) : {};
    } catch {
      req.body = {};
    }
    next();
  });
  req.on('error', () => {
    if (aborted) return;
    req.body = {};
    next();
  });
}
