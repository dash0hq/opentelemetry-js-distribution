// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';

import { expect } from 'chai';

import { detectGcp } from './detection';
import { createHttpMetadataClient } from './metadataClient';

const fixturesDirectory = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'gcp');
const testTimeoutMillis = 200;
const metadataPathPrefix = '/computeMetadata/v1/';

// The opt-out variable is read where the distribution adds the detector, not by detectGcp.
const skippedAtFunctionLevel = ['opt-out'];

type MetadataFixture =
  { responses?: Record<string, string>; errors?: Record<string, number>; flavor?: boolean } | { timeout: true };

/** Serves one scenario's metadata server answers, and records every request. */
class FakeMetadataServer {
  readonly requests: string[] = [];
  private server: http.Server;

  constructor(private readonly metadata: MetadataFixture | undefined) {
    this.server = http.createServer((req, res) => this.handle(req, res));
  }

  async start(): Promise<string> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop() {
    this.server.closeAllConnections?.();
    await new Promise(resolve => this.server.close(resolve));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = req.url ?? '';
    this.requests.push(`${req.method} ${url}`);
    if (!this.metadata || 'timeout' in this.metadata) {
      // Accept the connection and never answer.
      return;
    }
    const headers: Record<string, string> = this.metadata.flavor === false ? {} : { 'Metadata-Flavor': 'Google' };
    if (req.headers['metadata-flavor'] !== 'Google') {
      res.writeHead(403, headers).end();
      return;
    }
    const path =
      url.startsWith(metadataPathPrefix) && !url.includes('?') ? url.substring(metadataPathPrefix.length) : '';
    const body = this.metadata.responses?.[path];
    const error = this.metadata.errors?.[path];
    if (req.method === 'GET' && error !== undefined) {
      res.writeHead(error, headers).end();
    } else if (req.method === 'GET' && body !== undefined) {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' }).end(body);
    } else {
      res.writeHead(404, headers).end();
    }
  }
}

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

describe('GCP detection fixtures', () => {
  const scenarios = fs
    .readdirSync(fixturesDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

  it('finds the fixtures', () => {
    expect(scenarios).to.include('gce-debian12-x86');
  });

  scenarios
    .filter(scenario => !skippedAtFunctionLevel.includes(scenario))
    .forEach(scenario => {
      it(scenario, async () => {
        const directory = path.join(fixturesDirectory, scenario);
        const metadataFile = path.join(directory, 'metadata.json');
        const metadata: MetadataFixture | undefined = fs.existsSync(metadataFile) ? readJson(metadataFile) : undefined;

        const server = new FakeMetadataServer(metadata);
        const host = await server.start();
        try {
          const env: Record<string, string> = {
            ...readJson(path.join(directory, 'env.json')),
            GCE_METADATA_HOST: host,
          };

          const detection = detectGcp({
            root: path.join(directory, 'root'),
            env,
            metadata: createHttpMetadataClient(testTimeoutMillis),
          });
          const pending = detection.pending ? await detection.pending : {};

          expect({ ...pending, ...detection.attributes }).to.deep.equal(
            readJson(path.join(directory, 'expected.json')),
          );
          if (!metadata) {
            expect(server.requests).to.be.empty;
          }
          expect(server.requests.filter(request => request.includes('?'))).to.be.empty;
        } finally {
          await server.stop();
        }
      });
    });
});
