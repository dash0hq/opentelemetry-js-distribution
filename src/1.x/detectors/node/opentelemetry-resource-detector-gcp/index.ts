// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { DetectorSync, Resource } from '@opentelemetry/resources-1.x';

import { GcpAttributes, GcpDetectionInputs, detectGcp } from '../../../../util/gcp/detection';
import { createHttpMetadataClient } from '../../../../util/gcp/metadataClient';

export interface GcpDetectorOptions {
  /** Returns the attribute keys the user sets explicitly, which this detector leaves out. */
  explicitKeys?: () => Set<string>;
  /** Overrides the inputs of the detection, for tests. */
  inputs?: () => GcpDetectionInputs;
}

/**
 * Detects the GCP resource attributes for the dash0_gcp detector. Attributes that need a metadata call are
 * asynchronous, so exports wait for them. Not named GcpDetector, which identifies the upstream detector.
 */
export default class Dash0GcpDetector implements DetectorSync {
  constructor(private readonly options: GcpDetectorOptions = {}) {}

  detect(): Resource {
    const inputs = this.options.inputs?.() ?? {
      root: '/',
      env: process.env,
      metadata: createHttpMetadataClient(),
    };
    const explicitKeys = this.options.explicitKeys?.() ?? new Set<string>();
    const withoutExplicit = (attributes: GcpAttributes) =>
      Object.fromEntries(Object.entries(attributes).filter(([key]) => !explicitKeys.has(key)));
    const detection = detectGcp(inputs);
    return new Resource(withoutExplicit(detection.attributes), detection.pending?.then(withoutExplicit));
  }
}
