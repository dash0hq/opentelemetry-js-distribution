// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';

import { AwsMetadataClient, EcsMetadata, ImdsMetadata, ImdsRequest } from './detection';

/** Upper bound for all calls of one ECS or IMDS lookup together. */
export const metadataTimeoutMillis = 1000;

const imdsTokenTtlSeconds = '60';

/** Creates the metadata client that calls the ECS task metadata endpoint and IMDSv2 over HTTP, without retries. */
export function createHttpMetadataClient(timeoutMillis = metadataTimeoutMillis): AwsMetadataClient {
  return {
    async ecsMetadata(uri: string): Promise<EcsMetadata | undefined> {
      const deadline = Date.now() + timeoutMillis;
      try {
        const [container, task] = await Promise.all([
          request('GET', uri, {}, deadline).then(JSON.parse),
          request('GET', `${uri}/task`, {}, deadline).then(JSON.parse),
        ]);
        return { container, task };
      } catch {
        return undefined;
      }
    },

    async imds(endpoint: string, wanted: ImdsRequest): Promise<ImdsMetadata> {
      const deadline = Date.now() + timeoutMillis;
      let token: string;
      try {
        token = await request(
          'PUT',
          `${endpoint}/latest/api/token`,
          { 'X-aws-ec2-metadata-token-ttl-seconds': imdsTokenTtlSeconds },
          deadline,
        );
      } catch {
        return {};
      }
      const headers = { 'X-aws-ec2-metadata-token': token };
      const get = (asked: boolean, path: string, parse: (body: string) => any) =>
        asked
          ? request('GET', `${endpoint}${path}`, headers, deadline)
              .then(parse)
              .catch(() => undefined)
          : undefined;
      const trim = (body: string) => body.trim();
      const [identityDocument, hostname, partition] = await Promise.all([
        get(wanted.identityDocument, '/latest/dynamic/instance-identity/document', JSON.parse),
        get(wanted.hostname, '/latest/meta-data/hostname', trim),
        get(wanted.partition, '/latest/meta-data/services/partition', trim),
      ]);
      return { identityDocument, hostname, partition };
    },
  };
}

/** Sends one request and resolves to the response body. Rejects on a non-2xx status or when the deadline passes. */
function request(method: string, url: string, headers: Record<string, string>, deadline: number): Promise<string> {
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
