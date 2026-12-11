// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// Makes a declarative configuration file that declares no sampler record its spans with always_on, as the distribution
// does under environment configuration when OTEL_TRACES_SAMPLER is unset (see defaultSampler in init.ts). Without
// this, upstream applies the SDK default, parent_based with an always_on root, under which an incoming parent with the
// sampled flag off makes this process drop its spans.
//
// As for the resource detectors and propagators (see declarativeResourceDetectors.ts), OpenTelemetry JS has no
// sanctioned hook to customize the configuration model yet, so we wrap sdk-node's internal
// createTracerProviderFromConfig until it does. A file without a tracer_provider gets no tracer provider, as upstream
// has it; there are no spans to sample then.

import { patchCreateFromConfigExport } from './sdkNodeCreateFromConfig';

export type CreateTracerProviderFromConfig = (resource: unknown, tracerProvider: any, attributeLimits: unknown) => any;

/**
 * Wraps sdk-node's createTracerProviderFromConfig so that tracer_provider.sampler defaults to always_on. A sampler the
 * file declares is passed through unchanged, and so upstream validates it as usual.
 */
export function wrapCreateTracerProviderFromConfig(
  original: CreateTracerProviderFromConfig,
): CreateTracerProviderFromConfig {
  return (resource, tracerProvider, attributeLimits) => {
    if (tracerProvider != null && typeof tracerProvider === 'object' && tracerProvider.sampler == null) {
      // Copy rather than mutate, the model belongs to sdk-node.
      tracerProvider = { ...tracerProvider, sampler: { always_on: {} } };
    }
    return original(resource, tracerProvider, attributeLimits);
  };
}

/**
 * Patches sdk-node so that a configuration file without a sampler records its spans with always_on. Returns an error
 * message if sdk-node does not have the expected shape, in which case nothing is patched.
 */
export function installDeclarativeSamplerDefault(): string | undefined {
  return patchCreateFromConfigExport<CreateTracerProviderFromConfig>(
    'createTracerProviderFromConfig',
    wrapCreateTracerProviderFromConfig,
    3,
  );
}
