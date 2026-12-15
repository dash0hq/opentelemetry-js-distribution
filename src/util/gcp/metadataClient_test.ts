// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';
import { AddressInfo } from 'node:net';

import { expect } from 'chai';

import { createHttpMetadataClient } from './metadataClient';

describe('GCP metadata client', () => {
  let server: http.Server;
  let baseUrl: string;
  let requests: { url: string; flavor: string | string[] | undefined }[];
  let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;

  beforeEach(async () => {
    requests = [];
    server = http.createServer((req, res) => {
      requests.push({ url: req.url ?? '', flavor: req.headers['metadata-flavor'] });
      handler(req, res);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  function answer(bodies: Record<string, string>, headers: Record<string, string> = { 'Metadata-Flavor': 'Google' }) {
    handler = (req, res) => {
      const body = bodies[(req.url ?? '').replace('/computeMetadata/v1/', '')];
      if (body === undefined) {
        res.writeHead(404, headers).end();
      } else {
        res.writeHead(200, headers).end(body);
      }
    };
  }

  it('sends one GET per path with the Metadata-Flavor header, and returns the trimmed bodies', async () => {
    answer({ 'project/project-id': 'my-project\n', 'instance/id': '123' });
    const answered = await createHttpMetadataClient().get(baseUrl, ['project/project-id', 'instance/id']);
    expect(answered).to.deep.equal({ 'project/project-id': 'my-project', 'instance/id': '123' });
    expect(requests.map(r => r.url)).to.have.members([
      '/computeMetadata/v1/project/project-id',
      '/computeMetadata/v1/instance/id',
    ]);
    expect(requests.every(r => r.flavor === 'Google')).to.be.true;
  });

  it('leaves out a path that does not answer with 200', async () => {
    answer({ 'project/project-id': 'my-project' });
    const answered = await createHttpMetadataClient().get(baseUrl, ['project/project-id', 'instance/region']);
    expect(answered).to.deep.equal({ 'project/project-id': 'my-project' });
  });

  it('ignores responses without the Metadata-Flavor: Google header', async () => {
    answer({ 'project/project-id': 'my-project' }, {});
    expect(await createHttpMetadataClient().get(baseUrl, ['project/project-id'])).to.deep.equal({});
  });

  it('gives up on all paths together at the deadline, and keeps what answered before it', async () => {
    handler = (req, res) => {
      if (req.url?.endsWith('project/project-id')) {
        res.writeHead(200, { 'Metadata-Flavor': 'Google' }).end('my-project');
      }
      // Never answer the other paths.
    };
    const started = Date.now();
    const answered = await createHttpMetadataClient(100).get(baseUrl, [
      'project/project-id',
      'instance/id',
      'instance/region',
    ]);
    expect(Date.now() - started).to.be.lessThan(1000);
    expect(answered).to.deep.equal({ 'project/project-id': 'my-project' });
  });

  it('resolves to nothing when the server cannot be reached', async () => {
    expect(await createHttpMetadataClient(200).get('http://127.0.0.1:1', ['project/project-id'])).to.deep.equal({});
  });
});
