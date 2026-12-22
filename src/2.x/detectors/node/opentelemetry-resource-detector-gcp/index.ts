// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { DetectedResource, DetectedResourceAttributes, ResourceDetector } from '@opentelemetry/resources';

import { GCP_ATTRIBUTE_KEYS, GcpDetectionInputs, detectGcp } from '../../../../util/gcp/detection';
import { createHttpMetadataClient } from '../../../../util/gcp/metadataClient';

export interface GcpDetectorOptions {
  /** Returns the attribute keys the user sets explicitly, which this detector leaves out. */
  explicitKeys?: () => Set<string>;
  /** Overrides the inputs of the detection, for tests. */
  inputs?: () => GcpDetectionInputs;
}

/**
 * Detects the GCP resource attributes for the dash0_gcp detector. Attributes that need a metadata call are
 * promise-valued, so exports wait for them. Not named GcpDetector, which identifies the upstream detector.
 */
export default class Dash0GcpDetector implements ResourceDetector {
  constructor(private readonly options: GcpDetectorOptions = {}) {}

  detect(): DetectedResource {
    const inputs = this.options.inputs?.() ?? {
      root: '/',
      env: process.env,
      metadata: createHttpMetadataClient(),
    };
    const explicitKeys = this.options.explicitKeys?.() ?? new Set<string>();
    const detection = detectGcp(inputs);
    const attributes: DetectedResourceAttributes = {};
    for (const [key, value] of Object.entries(detection.attributes)) {
      if (!explicitKeys.has(key)) {
        attributes[key] = value;
      }
    }
    const pending = detection.pending;
    if (pending) {
      for (const key of GCP_ATTRIBUTE_KEYS) {
        if (!(key in attributes) && !explicitKeys.has(key)) {
          attributes[key] = pending.then(resolved => resolved[key]);
        }
      }
    }
    return { attributes };
  }
}
