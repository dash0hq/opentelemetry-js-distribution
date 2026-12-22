// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node-1.x';

import { describeUpstreamGcpDetectorReplacement } from '../util/gcp/upstreamGcpDetectorReplacement_testSuite';

describe('GCP detection settings', () => {
  describe('OTEL_NODE_RESOURCE_DETECTORS', () => {
    describeUpstreamGcpDetectorReplacement('1.x', getResourceDetectors);
  });
});
