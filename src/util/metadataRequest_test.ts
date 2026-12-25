// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';
import { AddressInfo } from 'node:net';

import { expect } from 'chai';

import { metadataRequest, startDeadline } from './metadataRequest';

describe('metadata request', () => {
  let server: http.Server;
  let url: string;
  let handler: http.RequestListener;

  beforeEach(async () => {
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  function blockEventLoop(millis: number) {
    const end = Date.now() + millis;
    while (Date.now() < end);
  }

  async function expectRejection(request: Promise<string>) {
    const outcome = await request.then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(outcome).to.equal('rejected');
  }

  it('returns the body when the event loop is blocked for longer than the timeout', async () => {
    handler = (_, res) => res.end('answer');
    const request = metadataRequest('GET', url, {}, startDeadline(200));
    blockEventLoop(400);
    expect(await request).to.equal('answer');
  });

  it('rejects at the deadline when there is no response', async () => {
    handler = () => {};
    const start = Date.now();
    await expectRejection(metadataRequest('GET', url, {}, startDeadline(200)));
    expect(Date.now() - start).to.be.within(150, 1000);
  });

  it('rejects at the deadline when the response does not end', async () => {
    handler = (_, res) => res.write('partial');
    await expectRejection(metadataRequest('GET', url, {}, startDeadline(200)));
  });

  it('rejects a request that starts after the deadline', async () => {
    handler = (_, res) => res.end('answer');
    const deadline = startDeadline(20);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(deadline.aborted).to.be.true;
    await expectRejection(metadataRequest('GET', url, {}, deadline));
  });
});
