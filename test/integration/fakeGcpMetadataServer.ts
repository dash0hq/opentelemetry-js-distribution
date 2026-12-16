// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const fixtures = path.join(__dirname, '..', 'fixtures', 'gcp');
const pathPrefix = '/computeMetadata/v1/';

/** Serves GCP metadata server answers by path, and records every request. */
export default class FakeGcpMetadataServer {
  readonly requests: string[] = [];
  private readonly server: http.Server;

  constructor(
    private readonly port: number,
    responses: Record<string, string>,
  ) {
    this.server = http.createServer((req, res) => {
      const url = req.url ?? '';
      this.requests.push(url);
      const headers = { 'Metadata-Flavor': 'Google' };
      const body = url.startsWith(pathPrefix) ? responses[url.substring(pathPrefix.length)] : undefined;
      if (req.headers['metadata-flavor'] !== 'Google') {
        res.writeHead(403, headers).end();
      } else if (body === undefined) {
        res.writeHead(404, headers).end();
      } else {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' }).end(body);
      }
    });
  }

  /** Returns the metadata responses and the environment of one of the shared GCP fixtures. */
  static fixture(scenario: string): { responses: Record<string, string>; env: Record<string, string> } {
    const directory = path.join(fixtures, scenario);
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    const hasMetadata = fs.existsSync(path.join(directory, 'metadata.json'));
    return { responses: hasMetadata ? read('metadata.json').responses : {}, env: read('env.json') };
  }

  /** The value for GCE_METADATA_HOST. */
  get host(): string {
    return `127.0.0.1:${this.port}`;
  }

  async start() {
    await new Promise<void>(resolve => this.server.listen(this.port, '127.0.0.1', resolve));
  }

  async stop() {
    this.server.closeAllConnections?.();
    await new Promise(resolve => this.server.close(resolve));
  }
}
