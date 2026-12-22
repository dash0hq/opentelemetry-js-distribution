// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node-1.x';

import { describeUpstreamAwsDetectorReplacement } from '../util/aws/upstreamAwsDetectorReplacement_testSuite';

describe('AWS detection settings', () => {
  describe('OTEL_NODE_RESOURCE_DETECTORS', () => {
    describeUpstreamAwsDetectorReplacement('1.x', getResourceDetectors);
  });
});
