// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect } from 'chai';

import {
  gcpDetectionEnabled,
  gcpDisabledButNamedMessage,
  replacesUpstreamGcpDetector,
  upstreamGcpReplacedMessage,
} from './settings';

describe('GCP detection settings', () => {
  const original = process.env.DASH0_GCP_RESOURCE_DETECTION;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.DASH0_GCP_RESOURCE_DETECTION;
    } else {
      process.env.DASH0_GCP_RESOURCE_DETECTION = original;
    }
  });

  describe('opt-out', () => {
    it('is enabled by default', () => {
      delete process.env.DASH0_GCP_RESOURCE_DETECTION;
      expect(gcpDetectionEnabled()).to.be.true;
    });

    it('is disabled by DASH0_GCP_RESOURCE_DETECTION=false', () => {
      process.env.DASH0_GCP_RESOURCE_DETECTION = 'FALSE';
      expect(gcpDetectionEnabled()).to.be.false;
    });

    it('stays enabled for any other value', () => {
      process.env.DASH0_GCP_RESOURCE_DETECTION = 'true';
      expect(gcpDetectionEnabled()).to.be.true;
    });
  });

  describe('replacing the upstream GCP detector', () => {
    let root: string;

    before(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'dash0-gcp-'));
    });

    after(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('replaces it while dash0_gcp is on', () => {
      delete process.env.DASH0_GCP_RESOURCE_DETECTION;
      expect(replacesUpstreamGcpDetector(root, {})).to.be.true;
      expect(replacesUpstreamGcpDetector(root, { K_SERVICE: 's', K_CONFIGURATION: 's' })).to.be.true;
      expect(replacesUpstreamGcpDetector(root, { KUBERNETES_SERVICE_HOST: '10.0.0.1' })).to.be.true;
    });

    for (const [platform, env] of [
      ['Cloud Functions (1st gen)', { FUNCTION_TARGET: 'handler' }],
      ['App Engine', { GAE_SERVICE: 'default' }],
      ['a Cloud Run worker pool', { CLOUD_RUN_WORKER_POOL: 'my-pool' }],
      ['a Cloud Run instance', { CLOUD_RUN_INSTANCE: 'my-instance' }],
    ] as const) {
      it(`keeps it on ${platform}`, () => {
        delete process.env.DASH0_GCP_RESOURCE_DETECTION;
        expect(replacesUpstreamGcpDetector(root, env)).to.be.false;
      });
    }

    it('keeps it while dash0_gcp is off', () => {
      process.env.DASH0_GCP_RESOURCE_DETECTION = 'false';
      expect(replacesUpstreamGcpDetector(root, {})).to.be.false;
    });
  });

  it('names the entry and the variable in the replacement message', () => {
    const message = upstreamGcpReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', 'gcp');
    expect(message).to.contain('upstream gcp resource detector');
    expect(message).to.contain('DASH0_GCP_RESOURCE_DETECTION=false');
  });

  it('names the variable in the message for a dropped dash0_gcp entry', () => {
    expect(gcpDisabledButNamedMessage()).to.contain('DASH0_GCP_RESOURCE_DETECTION=false');
  });
});
