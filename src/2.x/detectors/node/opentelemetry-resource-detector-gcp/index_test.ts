// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { detectResources, ResourceDetector } from '@opentelemetry/resources';
import { expect } from 'chai';

import Dash0GcpDetector from './index';
import { GcpDetectionInputs, GcpMetadataClient } from '../../../../util/gcp/detection';
import { isUpstreamGcpDetector } from '../../../../util/gcp/settings';

const computeEngineMetadata: Record<string, string> = {
  'project/project-id': 'my-project',
  'instance/id': '1234567890123456789',
  'instance/zone': 'projects/123456789012/zones/us-central1-a',
  'instance/name': 'my-vm',
};

const cloudRunMetadata: Record<string, string> = {
  'project/project-id': 'my-project',
  'instance/id': '0087244a80f4e1b8c7d2',
  'instance/region': 'projects/123456789012/regions/us-central1',
};

const serviceEnv = { K_SERVICE: 'my-service', K_REVISION: 'my-service-00001-abc', K_CONFIGURATION: 'my-service' };

const machineIdDetector: ResourceDetector = {
  detect: () => ({ attributes: { 'host.id': Promise.resolve('machine-id'), 'host.name': 'my-host' } }),
};

describe('GCP detector (SDK 2.x)', () => {
  let computeEngineRoot: string;
  let emptyRoot: string;

  before(() => {
    computeEngineRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dash0-gcp-'));
    fs.mkdirSync(path.join(computeEngineRoot, 'sys', 'class', 'dmi', 'id'), { recursive: true });
    fs.writeFileSync(
      path.join(computeEngineRoot, 'sys', 'class', 'dmi', 'id', 'product_name'),
      'Google Compute Engine\n',
    );
    emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dash0-gcp-'));
  });

  after(() => {
    fs.rmSync(computeEngineRoot, { recursive: true, force: true });
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  });

  function inputs(root: string, env: Record<string, string>, answers?: Record<string, string>) {
    const metadata: GcpMetadataClient = {
      get: async (_baseUrl, paths) => {
        if (!answers) {
          throw new Error('metadata server unreachable');
        }
        return Object.fromEntries(paths.filter(p => p in answers).map(p => [p, answers[p]]));
      },
    };
    return (): GcpDetectionInputs => ({ root, env, metadata });
  }

  it('returns the attributes from the environment as plain values and the rest as promises', async () => {
    const { attributes } = new Dash0GcpDetector({ inputs: inputs(emptyRoot, serviceEnv, cloudRunMetadata) }).detect();
    expect(attributes).to.include({ 'cloud.platform': 'gcp_cloud_run', 'faas.name': 'my-service' });
    expect(attributes!['cloud.account.id']).to.be.instanceOf(Promise);
    expect(await attributes!['cloud.account.id']).to.equal('my-project');
    expect(await attributes!['cloud.availability_zone']).to.be.undefined;
  });

  it('leaves out the keys the user sets explicitly', () => {
    const { attributes } = new Dash0GcpDetector({
      inputs: inputs(emptyRoot, serviceEnv, cloudRunMetadata),
      explicitKeys: () => new Set(['faas.name', 'cloud.region']),
    }).detect();
    expect(attributes).to.not.have.property('faas.name');
    expect(attributes).to.not.have.property('cloud.region');
    expect(attributes).to.have.property('cloud.account.id');
  });

  it('takes precedence over the generic detectors that run before it', async () => {
    const resource = detectResources({
      detectors: [
        machineIdDetector,
        new Dash0GcpDetector({ inputs: inputs(computeEngineRoot, {}, computeEngineMetadata) }),
      ],
    });
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.include({
      'host.id': '1234567890123456789',
      'host.name': 'my-vm',
      'cloud.platform': 'gcp_compute_engine',
    });
  });

  it('leaves the generic host attributes when the metadata server does not answer', async () => {
    const resource = detectResources({
      detectors: [machineIdDetector, new Dash0GcpDetector({ inputs: inputs(computeEngineRoot, {}) })],
    });
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.include({
      'host.id': 'machine-id',
      'host.name': 'my-host',
      'cloud.platform': 'gcp_compute_engine',
    });
  });

  it('adds nothing off GCP', () => {
    const { attributes } = new Dash0GcpDetector({ inputs: inputs(emptyRoot, {}, computeEngineMetadata) }).detect();
    expect(attributes).to.deep.equal({});
  });

  it('is not mistaken for the upstream GCP detector', () => {
    expect(isUpstreamGcpDetector(new Dash0GcpDetector())).to.be.false;
  });
});
