// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node';
import { getResourceDetectors as getResourceDetectors1x } from '@opentelemetry/auto-instrumentations-node-1.x';
import { expect } from 'chai';

import {
  awsDetectionEnabled,
  awsDisabledButNamedMessage,
  resourceAttributeKeysFromEnvironment,
  upstreamAwsReplacedMessage,
  withoutReplacedUpstreamAwsDetectors,
} from './settings';
import { withEnvironmentVariable } from '../environment';

describe('AWS detection settings', () => {
  describe('opt-out', () => {
    const original = process.env.DASH0_AWS_RESOURCE_DETECTION;

    afterEach(() => {
      if (original === undefined) {
        delete process.env.DASH0_AWS_RESOURCE_DETECTION;
      } else {
        process.env.DASH0_AWS_RESOURCE_DETECTION = original;
      }
    });

    it('is enabled by default', () => {
      delete process.env.DASH0_AWS_RESOURCE_DETECTION;
      expect(awsDetectionEnabled()).to.be.true;
    });

    it('is disabled by DASH0_AWS_RESOURCE_DETECTION=false', () => {
      process.env.DASH0_AWS_RESOURCE_DETECTION = 'FALSE';
      expect(awsDetectionEnabled()).to.be.false;
    });

    it('stays enabled for any other value', () => {
      process.env.DASH0_AWS_RESOURCE_DETECTION = 'true';
      expect(awsDetectionEnabled()).to.be.true;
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
          const kept = withoutReplacedUpstreamAwsDetectors(detectors, value, line => logged.push(line));
          return { all: classNames(detectors), kept: classNames(kept), logged };
        }

        it('replaces the EC2, ECS and EKS members of aws, and keeps Lambda and Beanstalk', () => {
          const { all, kept, logged } = filtered('aws');
          expect(all).to.include.members(['AwsEc2Detector', 'AwsEcsDetector', 'AwsEksDetector']);
          expect(kept).to.deep.equal(['AwsBeanstalkDetector', 'AwsLambdaDetector']);
          expect(logged).to.deep.equal([upstreamAwsReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', 'aws')]);
        });

        it('replaces them in all, and keeps the other detectors in order', () => {
          const { all, kept, logged } = filtered('all');
          expect(kept).to.deep.equal(
            all.filter(name => !['AwsEc2Detector', 'AwsEcsDetector', 'AwsEksDetector'].includes(name)),
          );
          expect(kept).to.include.members(['ContainerDetector', 'AwsBeanstalkDetector', 'AwsLambdaDetector']);
          expect(logged).to.have.length(1);
          expect(logged[0]).to.contain('upstream all resource detector');
        });

        it('logs one line per entry', () => {
          expect(filtered('aws,host,all,aws').logged).to.have.length(2);
        });

        it('leaves a value without aws alone, and logs nothing', () => {
          const { all, kept, logged } = filtered('host');
          expect(kept).to.deep.equal(all);
          expect(logged).to.be.empty;
        });

        it('matches names exactly, as upstream does', () => {
          expect(filtered('host, aws').logged).to.be.empty;
        });
      });
    }
  });

  describe('OTEL_RESOURCE_ATTRIBUTES', () => {
    it('returns the keys', () => {
      const keys = resourceAttributeKeysFromEnvironment({
        OTEL_RESOURCE_ATTRIBUTES: 'cloud.region=eu-west-1, host.id=abc,,novalue,=x,a%2Eb=c',
      });
      expect([...keys]).to.deep.equal(['cloud.region', 'host.id', 'a.b']);
    });

    it('returns no keys when the variable is unset', () => {
      expect(resourceAttributeKeysFromEnvironment({}).size).to.equal(0);
    });
  });

  it('names the entry and the variable in the replacement message', () => {
    const message = upstreamAwsReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', 'aws');
    expect(message).to.contain('upstream aws resource detector');
    expect(message).to.contain('DASH0_AWS_RESOURCE_DETECTION=false');
  });

  it('names the variable in the message for a dropped dash0_aws entry', () => {
    expect(awsDisabledButNamedMessage()).to.contain('DASH0_AWS_RESOURCE_DETECTION=false');
  });
});
