// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node';
import { getResourceDetectors as getResourceDetectors1x } from '@opentelemetry/auto-instrumentations-node-1.x';
import { expect } from 'chai';

import {
  gcpDetectionEnabled,
  gcpDisabledButNamedMessage,
  replacesUpstreamGcpDetector,
  upstreamGcpReplacedMessage,
  withoutUpstreamGcpDetector,
} from './settings';
import { withEnvironmentVariable } from '../environment';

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

  describe('OTEL_NODE_RESOURCE_DETECTORS', () => {
    const lines = [
      ['2.x', getResourceDetectors as () => unknown[]],
      ['1.x', getResourceDetectors1x as () => unknown[]],
    ] as const;

    function classNames(detectors: unknown[]): string[] {
      return detectors.map(detector => (detector as object).constructor.name);
    }

    for (const [line, upstream] of lines) {
      describe(`with the upstream ${line} detectors`, () => {
        function filtered(value: string) {
          const logged: string[] = [];
          const detectors = withEnvironmentVariable('OTEL_NODE_RESOURCE_DETECTORS', value, upstream);
          const kept = withoutUpstreamGcpDetector(detectors, value, line => logged.push(line));
          return { all: classNames(detectors), kept: classNames(kept), logged };
        }

        it('replaces gcp', () => {
          const { all, kept, logged } = filtered('gcp');
          expect(all).to.deep.equal(['GcpDetector']);
          expect(kept).to.be.empty;
          expect(logged).to.deep.equal([upstreamGcpReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', 'gcp')]);
        });

        it('replaces it in all, and keeps the other detectors in order', () => {
          const { all, kept, logged } = filtered('all');
          expect(all).to.include('GcpDetector');
          expect(kept).to.deep.equal(all.filter(name => name !== 'GcpDetector'));
          expect(logged).to.have.length(1);
          expect(logged[0]).to.contain('upstream all resource detector');
        });

        it('logs one line per entry', () => {
          expect(filtered('gcp,host,all,gcp').logged).to.have.length(2);
        });

        it('leaves a value without gcp alone, and logs nothing', () => {
          const { all, kept, logged } = filtered('host,aws');
          expect(kept).to.deep.equal(all);
          expect(logged).to.be.empty;
        });

        it('matches names exactly, as upstream does', () => {
          expect(filtered('host, gcp').logged).to.be.empty;
        });
      });
    }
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
