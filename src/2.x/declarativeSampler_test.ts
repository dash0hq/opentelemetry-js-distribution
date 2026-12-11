// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import path from 'node:path';

import { ROOT_CONTEXT, TraceFlags, trace } from '@opentelemetry/api';
import { defaultResource } from '@opentelemetry/resources';
import { expect } from 'chai';

import {
  CreateTracerProviderFromConfig,
  installDeclarativeSamplerDefault,
  wrapCreateTracerProviderFromConfig,
} from './declarativeSampler';

// The module installDeclarativeSamplerDefault patches, located the same way (see declarativeResourceDetectors_test.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const createFromConfigModule = require(
  path.join(path.dirname(require.resolve('@opentelemetry/sdk-node')), 'create-from-config'),
);

const tracerProviderWithoutSampler = { processors: [] };

const parentBasedAlwaysOn = { parent_based: { root: { always_on: {} } } };

describe('declarative sampler default', () => {
  let original: CreateTracerProviderFromConfig;
  let wrapped: CreateTracerProviderFromConfig;

  beforeEach(() => {
    original = createFromConfigModule.createTracerProviderFromConfig;
    wrapped = wrapCreateTracerProviderFromConfig(original);
  });

  function recordsSpan(create: CreateTracerProviderFromConfig, tracerProvider: unknown, parentSampled: boolean) {
    const provider = create(defaultResource(), tracerProvider, undefined);
    const parentContext = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      traceFlags: parentSampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
      isRemote: true,
    });
    const span = provider.getTracer('test').startSpan('test', {}, parentContext);
    const recording = span.isRecording();
    span.end();
    return recording;
  }

  it('drops spans under an unsampled parent without the wrapper', () => {
    expect(recordsSpan(original, tracerProviderWithoutSampler, false)).to.be.false;
  });

  it('records spans under an unsampled parent when the file declares no sampler', () => {
    expect(recordsSpan(wrapped, tracerProviderWithoutSampler, false)).to.be.true;
  });

  it('records spans under an unsampled parent when the file declares an empty sampler', () => {
    expect(recordsSpan(wrapped, { ...tracerProviderWithoutSampler, sampler: null }, false)).to.be.true;
  });

  it('records spans under a sampled parent when the file declares no sampler', () => {
    expect(recordsSpan(wrapped, tracerProviderWithoutSampler, true)).to.be.true;
  });

  it('keeps the sampler the file declares', () => {
    const tracerProvider = { ...tracerProviderWithoutSampler, sampler: parentBasedAlwaysOn };
    expect(recordsSpan(wrapped, tracerProvider, false)).to.be.false;
    expect(recordsSpan(wrapped, tracerProvider, true)).to.be.true;
  });

  it('keeps always_off when the file declares it', () => {
    const tracerProvider = { ...tracerProviderWithoutSampler, sampler: { always_off: {} } };
    expect(recordsSpan(wrapped, tracerProvider, true)).to.be.false;
  });

  it('does not modify the configuration model', () => {
    const tracerProvider = { ...tracerProviderWithoutSampler };
    wrapped(defaultResource(), tracerProvider, undefined);
    expect(tracerProvider).to.deep.equal(tracerProviderWithoutSampler);
  });

  it('lets upstream reject an unknown sampler', () => {
    expect(() =>
      wrapped(defaultResource(), { ...tracerProviderWithoutSampler, sampler: { unknown: {} } }, undefined),
    ).to.throw(/unknown Sampler name: "unknown"/);
  });

  describe('installation', () => {
    let originalDescriptor: PropertyDescriptor;

    before(() => {
      originalDescriptor = Object.getOwnPropertyDescriptor(createFromConfigModule, 'createTracerProviderFromConfig')!;
    });

    afterEach(() => {
      Object.defineProperty(createFromConfigModule, 'createTracerProviderFromConfig', originalDescriptor);
    });

    it('patches sdk-node', () => {
      expect(installDeclarativeSamplerDefault()).to.be.undefined;
      expect(createFromConfigModule.createTracerProviderFromConfig).to.not.equal(original);
      expect(recordsSpan(createFromConfigModule.createTracerProviderFromConfig, tracerProviderWithoutSampler, false)).to
        .be.true;
    });

    it('does not patch a createTracerProviderFromConfig that takes a component registry first', () => {
      const withRegistry = (_registry: unknown, resource: unknown, tracerProvider: unknown, attributeLimits: unknown) =>
        original(resource, tracerProvider, attributeLimits);
      createFromConfigModule.createTracerProviderFromConfig = withRegistry;
      expect(installDeclarativeSamplerDefault()).to.match(/takes 4 parameters, expected 3/);
      expect(createFromConfigModule.createTracerProviderFromConfig).to.equal(withRegistry);
    });
  });
});
