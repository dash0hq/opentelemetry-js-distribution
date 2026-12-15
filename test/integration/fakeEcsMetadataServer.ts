// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const fixtures = path.join(__dirname, '..', 'fixtures', 'aws');

/** Serves the ECS task metadata endpoint v4 of one of the shared AWS fixtures. */
export default class FakeEcsMetadataServer {
  private readonly server: http.Server;

  constructor(
    private readonly port: number,
    scenario: string,
  ) {
    const directory = path.join(fixtures, scenario, 'ecs-metadata-v4');
    const container = fs.readFileSync(path.join(directory, 'container.json'), 'utf8');
    const task = fs.readFileSync(path.join(directory, 'task.json'), 'utf8');
    this.server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(req.url?.endsWith('/task') ? task : container);
    });
  }

  /** The value for ECS_CONTAINER_METADATA_URI_V4. */
  get uri(): string {
    return `http://127.0.0.1:${this.port}/v4/0123456789abcdef0123456789abcde2-2112007601`;
  }

  async start() {
    await new Promise<void>(resolve => this.server.listen(this.port, '127.0.0.1', resolve));
  }

  async stop() {
    await new Promise(resolve => this.server.close(resolve));
  }
}
