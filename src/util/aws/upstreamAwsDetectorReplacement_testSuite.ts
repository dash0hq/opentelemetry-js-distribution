// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import { upstreamAwsReplacedMessage, withoutReplacedUpstreamAwsDetectors } from './settings';
import { withEnvironmentVariable } from '../environment';

/**
 * Defines the tests for withoutReplacedUpstreamAwsDetectors against one SDK line's getResourceDetectors. Each line's
 * test file calls this, since the upstream detectors come from that line's own npm root.
 */
export function describeUpstreamAwsDetectorReplacement(line: string, upstream: () => unknown[]) {
  describe(`with the upstream ${line} detectors`, () => {
    function filtered(value: string) {
      const logged: string[] = [];
      const detectors = withEnvironmentVariable('OTEL_NODE_RESOURCE_DETECTORS', value, upstream);
      const kept = withoutReplacedUpstreamAwsDetectors(detectors, value, entry => logged.push(entry));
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

function classNames(detectors: unknown[]): string[] {
  return detectors.map(detector => (detector as object).constructor.name);
}
