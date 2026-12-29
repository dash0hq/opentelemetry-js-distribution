// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node';

import { describeUpstreamAwsDetectorReplacement } from '../util/aws/upstreamAwsDetectorReplacement_testSuite';

describe('AWS detection settings', () => {
  describe('OTEL_NODE_RESOURCE_DETECTORS', () => {
    describeUpstreamAwsDetectorReplacement('2.x', getResourceDetectors);
  });
});
