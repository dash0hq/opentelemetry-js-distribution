// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';

/**
 * Sends one request to a cloud metadata endpoint and resolves to the response body. Rejects on a non-2xx status, on a
 * response that lacks one of the required headers, or when the deadline passes. Never retries.
 */
export function metadataRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  deadline: number,
  requiredResponseHeaders: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error(`timeout before ${method} ${url}`));
      return;
    }
    let req: http.ClientRequest;
    try {
      req = http.request(url, { method, headers, agent: false }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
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
        res.on('error', fail);
      });
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => req.destroy(new Error(`timeout for ${method} ${url}`)), remaining);
    function fail(error: Error) {
      clearTimeout(timer);
      reject(error);
    }
    req.on('error', fail);
    req.end();
  });
}
