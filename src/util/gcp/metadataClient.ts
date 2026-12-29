// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { GcpMetadataClient } from './detection';
import { metadataRequest, startDeadline } from '../metadataRequest';

/** Upper bound for all calls of one metadata lookup together. */
export const metadataTimeoutMillis = 1000;

const flavorHeader = { 'Metadata-Flavor': 'Google' };

/**
 * Creates the metadata client that calls the GCP metadata server over HTTP, with one GET per path and without retries.
 * It ignores a response that lacks the Metadata-Flavor: Google header.
 */
export function createHttpMetadataClient(timeoutMillis = metadataTimeoutMillis): GcpMetadataClient {
  return {
    async get(baseUrl: string, paths: readonly string[]): Promise<Record<string, string>> {
      const deadline = startDeadline(timeoutMillis);
      const bodies = await Promise.all(
        paths.map(path =>
          metadataRequest('GET', `${baseUrl}/computeMetadata/v1/${path}`, flavorHeader, deadline, flavorHeader).then(
            body => body.trim(),
            () => undefined,
          ),
        ),
      );
      const answered: Record<string, string> = {};
      paths.forEach((path, i) => {
        const body = bodies[i];
        if (body) {
          answered[path] = body;
        }
      });
      return answered;
    },
  };
}
