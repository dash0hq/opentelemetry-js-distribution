// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { DetectorSync, Resource } from '@opentelemetry/resources-1.x';

import { AwsAttributes, AwsDetectionInputs, detectAws } from '../../../../util/aws/detection';
import { createHttpMetadataClient } from '../../../../util/aws/metadataClient';

export interface AwsDetectorOptions {
  /** Returns the attribute keys the user sets explicitly, which this detector leaves out. */
  explicitKeys?: () => Set<string>;
  /** Overrides the inputs of the detection, for tests. */
  inputs?: () => AwsDetectionInputs;
}

/**
 * Detects the AWS resource attributes for the dash0_aws detector. Attributes that need a metadata call are
 * asynchronous, so exports wait for them.
 */
export default class AwsDetector implements DetectorSync {
  constructor(private readonly options: AwsDetectorOptions = {}) {}

  detect(): Resource {
    const inputs = this.options.inputs?.() ?? {
      root: '/',
      env: process.env,
      metadata: createHttpMetadataClient(),
    };
    const explicitKeys = this.options.explicitKeys?.() ?? new Set<string>();
    const withoutExplicit = (attributes: AwsAttributes) =>
      Object.fromEntries(Object.entries(attributes).filter(([key]) => !explicitKeys.has(key)));
    const detection = detectAws(inputs);
    return new Resource(withoutExplicit(detection.attributes), detection.pending?.then(withoutExplicit));
  }
}
