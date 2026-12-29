// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import { upstreamGcpReplacedMessage, withoutUpstreamGcpDetector } from './settings';
import { withEnvironmentVariable } from '../environment';

/**
 * Defines the tests for withoutUpstreamGcpDetector against one SDK line's getResourceDetectors. Each line's test file
 * calls this, since the upstream detectors come from that line's own npm root.
 */
export function describeUpstreamGcpDetectorReplacement(line: string, upstream: () => unknown[]) {
  describe(`with the upstream ${line} detectors`, () => {
    function filtered(value: string) {
      const logged: string[] = [];
      const detectors = withEnvironmentVariable('OTEL_NODE_RESOURCE_DETECTORS', value, upstream);
      const kept = withoutUpstreamGcpDetector(detectors, value, entry => logged.push(entry));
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

function classNames(detectors: unknown[]): string[] {
  return detectors.map(detector => (detector as object).constructor.name);
}
