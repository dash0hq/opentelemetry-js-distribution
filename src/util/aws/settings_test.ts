// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import {
  awsDetectionEnabled,
  awsDisabledButNamedMessage,
  resourceAttributeKeysFromEnvironment,
  upstreamAwsReplacedMessage,
} from './settings';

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
