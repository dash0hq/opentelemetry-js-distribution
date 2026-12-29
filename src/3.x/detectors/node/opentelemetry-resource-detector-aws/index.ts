// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { DetectedResource, DetectedResourceAttributes, ResourceDetector } from '@opentelemetry/resources';

import { AWS_ATTRIBUTE_KEYS, AwsDetectionInputs, detectAws } from '../../../../util/aws/detection';
import { createHttpMetadataClient } from '../../../../util/aws/metadataClient';

export interface AwsDetectorOptions {
  /** Returns the attribute keys the user sets explicitly, which this detector leaves out. */
  explicitKeys?: () => Set<string>;
  /** Overrides the inputs of the detection, for tests. */
  inputs?: () => AwsDetectionInputs;
}

/**
 * Detects the AWS resource attributes for the dash0_aws detector. Attributes that need a metadata call are
 * promise-valued, so exports wait for them.
 */
export default class AwsDetector implements ResourceDetector {
  constructor(private readonly options: AwsDetectorOptions = {}) {}

  detect(): DetectedResource {
    const inputs = this.options.inputs?.() ?? {
      root: '/',
      env: process.env,
      metadata: createHttpMetadataClient(),
    };
    const explicitKeys = this.options.explicitKeys?.() ?? new Set<string>();
    const detection = detectAws(inputs);
    const attributes: DetectedResourceAttributes = {};
    for (const [key, value] of Object.entries(detection.attributes)) {
      if (!explicitKeys.has(key)) {
        attributes[key] = value;
      }
    }
    const pending = detection.pending;
    if (pending) {
      for (const key of AWS_ATTRIBUTE_KEYS) {
        if (!(key in attributes) && !explicitKeys.has(key)) {
          attributes[key] = pending.then(resolved => resolved[key]);
        }
      }
    }
    return { attributes };
  }
}
