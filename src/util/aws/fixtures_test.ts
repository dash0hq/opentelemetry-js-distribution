// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';

import { expect } from 'chai';

import { detectAws } from './detection';
import { createHttpMetadataClient } from './metadataClient';

const fixturesDirectory = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'aws');
const testTimeoutMillis = 200;

// The opt-out variable is read where the distribution adds the detector, not by detectAws.
const skippedAtFunctionLevel = ['opt-out'];

interface ImdsFixture {
  behavior: 'answers' | 'timeout';
  token?: string;
  routes?: Record<string, unknown>;
}

type EcsFixture =
  | { behavior: 'answers'; container: string; task: string }
  | { behavior: 'error'; status: number }
  | { behavior: 'timeout' };

function readEcsFixture(directory: string): EcsFixture | undefined {
  if (!fs.existsSync(directory)) {
    return undefined;
  }
  const behaviorFile = path.join(directory, 'behavior.json');
  if (fs.existsSync(behaviorFile)) {
    return readJson(behaviorFile);
  }
  return {
    behavior: 'answers',
    container: fs.readFileSync(path.join(directory, 'container.json'), 'utf8'),
    task: fs.readFileSync(path.join(directory, 'task.json'), 'utf8'),
  };
}

/** Serves one scenario's ECS and IMDS metadata, and records every request. */
class FakeMetadataServer {
  readonly requests: string[] = [];
  private server: http.Server;

  constructor(
    private readonly ecs: EcsFixture | undefined,
    private readonly imds: ImdsFixture | undefined,
  ) {
    this.server = http.createServer((req, res) => this.handle(req, res));
  }

  async start(): Promise<string> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop() {
    this.server.closeAllConnections?.();
    await new Promise(resolve => this.server.close(resolve));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = req.url ?? '';
    this.requests.push(`${req.method} ${url}`);
    if (url.startsWith('/v4/') && this.ecs) {
      switch (this.ecs.behavior) {
        case 'timeout':
          // Accept the connection and never answer.
          return;
        case 'error':
          res.writeHead(this.ecs.status).end();
          return;
        default:
          res
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(url.endsWith('/task') ? this.ecs.task : this.ecs.container);
          return;
      }
    }
    if (url.startsWith('/latest/') && this.imds) {
      if (this.imds.behavior === 'timeout') {
        // Accept the connection and never answer.
        return;
      }
      if (req.method === 'PUT' && url === '/latest/api/token') {
        res.writeHead(200).end(this.imds.token);
        return;
      }
      const route = this.imds.routes?.[url];
      if (req.method === 'GET' && route !== undefined && req.headers['x-aws-ec2-metadata-token'] === this.imds.token) {
        res.writeHead(200).end(typeof route === 'string' ? route : JSON.stringify(route));
        return;
      }
    }
    res.writeHead(404).end();
  }
}

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

describe('AWS detection fixtures', () => {
  const scenarios = fs
    .readdirSync(fixturesDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

  it('finds the fixtures', () => {
    expect(scenarios).to.include('ec2-nitro-al2023-x86');
  });

  scenarios
    .filter(scenario => !skippedAtFunctionLevel.includes(scenario))
    .forEach(scenario => {
      it(scenario, async () => {
        const directory = path.join(fixturesDirectory, scenario);
        const ecsDirectory = path.join(directory, 'ecs-metadata-v4');
        const imdsFile = path.join(directory, 'imds.json');
        const ecs = readEcsFixture(ecsDirectory);
        const imds: ImdsFixture | undefined = fs.existsSync(imdsFile) ? readJson(imdsFile) : undefined;

        const server = new FakeMetadataServer(ecs, imds);
        const baseUrl = await server.start();
        try {
          const env: Record<string, string> = { ...readJson(path.join(directory, 'env.json')) };
          if (env.ECS_CONTAINER_METADATA_URI_V4) {
            env.ECS_CONTAINER_METADATA_URI_V4 = baseUrl + new URL(env.ECS_CONTAINER_METADATA_URI_V4).pathname;
          }
          env.AWS_EC2_METADATA_SERVICE_ENDPOINT = baseUrl;

          const detection = detectAws({
            root: path.join(directory, 'root'),
            env,
            metadata: createHttpMetadataClient(testTimeoutMillis),
          });
          const pending = detection.pending ? await detection.pending : {};

          expect({ ...pending, ...detection.attributes }).to.deep.equal(
            readJson(path.join(directory, 'expected.json')),
          );
          if (!ecs) {
            expect(server.requests.filter(request => request.includes('/v4/'))).to.be.empty;
          }
          if (!imds) {
            expect(server.requests.filter(request => request.includes('/latest/'))).to.be.empty;
          }
        } finally {
          await server.stop();
        }
      });
    });
});
