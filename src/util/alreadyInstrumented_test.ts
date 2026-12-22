// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import { otelSdkAlreadyLoaded } from './alreadyInstrumented';

describe('already instrumented', () => {
  it('detects sdk-node up to 0.2xx', () => {
    expect(otelSdkAlreadyLoaded(['/app/node_modules/@opentelemetry/sdk-node/build/src/sdk.js'])).to.be.true;
  });

  it('detects sdk-node 0.300 and later', () => {
    expect(otelSdkAlreadyLoaded(['/app/node_modules/@opentelemetry/sdk-node/dist/sdk.cjs'])).to.be.true;
  });

  it('detects sdk-node on Windows', () => {
    expect(otelSdkAlreadyLoaded(['C:\\app\\node_modules\\@opentelemetry\\sdk-node\\dist\\sdk.cjs'])).to.be.true;
  });

  it('ignores other modules', () => {
    expect(
      otelSdkAlreadyLoaded([
        '/app/node_modules/@opentelemetry/sdk-node/dist/index.cjs.map',
        '/app/node_modules/@opentelemetry/sdk-trace/dist/index.cjs',
        '/app/node_modules/@dash0/opentelemetry/dist/src/3.x/init.js',
      ]),
    ).to.be.false;
  });
});
