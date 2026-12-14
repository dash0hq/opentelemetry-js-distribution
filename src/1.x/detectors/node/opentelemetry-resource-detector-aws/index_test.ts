// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import path from 'node:path';

import { DetectorSync, detectResourcesSync, Resource } from '@opentelemetry/resources-1.x';
import { expect } from 'chai';

import AwsDetector from './index';
import { AwsDetectionInputs, AwsMetadataClient } from '../../../../util/aws/detection';

const fixtures = path.join(__dirname, '..', '..', '..', '..', '..', 'test', 'fixtures', 'aws');

function readJson(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fixtureInputs(scenario: string): () => AwsDetectionInputs {
  const directory = path.join(fixtures, scenario);
  const ecsDirectory = path.join(directory, 'ecs-metadata-v4');
  const metadata: AwsMetadataClient = {
    ecsMetadata: async () => ({
      container: readJson(path.join(ecsDirectory, 'container.json')),
      task: readJson(path.join(ecsDirectory, 'task.json')),
    }),
    imds: async () => ({}),
  };
  return () => ({ root: path.join(directory, 'root'), env: readJson(path.join(directory, 'env.json')), metadata });
}

const machineIdDetector: DetectorSync = {
  detect: () => new Resource({ 'host.name': 'my-host' }, Promise.resolve({ 'host.id': 'machine-id' })),
};

describe('AWS detector (SDK 1.x)', () => {
  it('returns the attributes from files synchronously', () => {
    const resource = new AwsDetector({ inputs: fixtureInputs('ec2-nitro-al2023-x86') }).detect();
    expect(resource.asyncAttributesPending).to.be.false;
    expect(resource.attributes).to.include({
      'cloud.platform': 'aws_ec2',
      'host.id': 'i-0123456789abcdef0',
      'cloud.account.id': '123456789012',
    });
  });

  it('returns the attributes from the ECS task metadata asynchronously', async () => {
    const resource = new AwsDetector({ inputs: fixtureInputs('ecs-fargate-task') }).detect();
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.include({
      'cloud.platform': 'aws_ecs',
      'aws.ecs.task.family': 'resdet-probe-fargate',
    });
  });

  it('leaves out the keys the user sets explicitly', async () => {
    const resource = new AwsDetector({
      inputs: fixtureInputs('ecs-fargate-task'),
      explicitKeys: () => new Set(['cloud.platform', 'cloud.region']),
    }).detect();
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.not.have.property('cloud.platform');
    expect(resource.attributes).to.not.have.property('cloud.region');
    expect(resource.attributes).to.have.property('cloud.account.id');
  });

  it('takes precedence over the generic detectors that run before it', async () => {
    const resource = detectResourcesSync({
      detectors: [machineIdDetector, new AwsDetector({ inputs: fixtureInputs('ec2-nitro-al2023-x86') })],
    });
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.include({
      'host.id': 'i-0123456789abcdef0',
      'host.name': 'ip-192-0-2-10.us-west-2.compute.internal',
    });
  });

  it('leaves host.id to the generic detectors on Fargate', async () => {
    const resource = detectResourcesSync({
      detectors: [machineIdDetector, new AwsDetector({ inputs: fixtureInputs('ecs-fargate-task') })],
    });
    await resource.waitForAsyncAttributes?.();
    expect(resource.attributes).to.include({
      'host.id': 'machine-id',
      'host.name': 'my-host',
      'cloud.platform': 'aws_ecs',
    });
  });

  it('adds nothing off AWS', () => {
    const resource = new AwsDetector({ inputs: fixtureInputs('off-aws-kvm') }).detect();
    expect(resource.attributes).to.deep.equal({});
  });
});
