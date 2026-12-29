// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';

const deadlineTicks = 10;

/**
 * Returns a signal that aborts after the given time, for all requests of one lookup together. Time in which the
 * application blocks the event loop does not count, except for up to a tenth of the timeout per block.
 */
export function startDeadline(timeoutMillis: number): AbortSignal {
  const controller = new AbortController();
  let ticks = 0;
  // A single timer would fire right after a long block, before Node.js reads the responses that arrived meanwhile.
  const timer = setInterval(() => {
    if (++ticks >= deadlineTicks) {
      clearInterval(timer);
      controller.abort();
    }
  }, timeoutMillis / deadlineTicks);
  // A pending request keeps the process alive by itself.
  timer.unref();
  return controller.signal;
}

/**
 * Sends one request to a cloud metadata endpoint and resolves to the response body. Rejects on a non-2xx status, on a
 * response that lacks one of the required headers, or when the deadline aborts. Never retries.
 */
export function metadataRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  deadline: AbortSignal,
  requiredResponseHeaders: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (deadline.aborted) {
      reject(new Error(`timeout before ${method} ${url}`));
      return;
    }
    let req: http.ClientRequest;
    try {
      req = http.request(url, { method, headers, agent: false }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            reject(new Error(`${method} ${url} returned ${status}`));
            return;
          }
          for (const [name, value] of Object.entries(requiredResponseHeaders)) {
            if (res.headers[name.toLowerCase()] !== value) {
              reject(new Error(`${method} ${url} answered without ${name}: ${value}`));
              return;
            }
          }
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
        res.on('error', reject);
      });
    } catch (e) {
      reject(e);
      return;
    }
    req.on('error', reject);
    // Node.js 16 ignores the signal option of http.request once the request has been sent.
    deadline.addEventListener('abort', () => req.destroy(new Error(`timeout for ${method} ${url}`)), { once: true });
    req.end();
  });
}
