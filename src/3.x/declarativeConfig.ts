// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// Adds the Dash0 components to a declarative configuration file, through the component provider registry and the
// customizeConfig hook of startNodeSdk:
//
// - the resource detectors dash0_aws, dash0_gcp, dash0_distribution, dash0_kubernetes and dash0_service_name,
// - the propagator xray,
// - always_on as the sampler when the file's tracer_provider declares none, as under environment configuration when
//   OTEL_TRACES_SAMPLER is unset (see defaultSampler in init.ts).
//
// The resource detectors rank as follows. Attributes from dash0_distribution and dash0_kubernetes rank below the file's
// own attributes and upstream's detectors. The service name fallback only applies when nothing else produces a service
// name, and then only its service.name ranks above upstream. The cloud detectors dash0_aws and dash0_gcp rank above
// upstream's detectors, so that host.id is the instance ID, and below the file's own attributes. Each runs unless its
// opt-out variable is false, whether the file names it or not. While disabled, an entry naming it is dropped with a
// warning. While enabled, an entry naming the upstream detector it replaces runs as the cloud detector plus the upstream
// detectors it keeps, e.g. Lambda and Elastic Beanstalk for aws.
//
// Upstream merges detectors in order, each above the previous one, so that ranking needs one detector that sees all of
// them. customizeConfig replaces the file's detector list with a single composite detector, which builds the upstream
// detectors the file names through the registry and merges the results.

import { AttributeValue, diag, TextMapPropagator } from '@opentelemetry/api';
import { AWSXRayPropagator } from '@opentelemetry/propagator-aws-xray';
import {
  DetectedResource,
  DetectedResourceAttributes,
  detectResources,
  emptyResource,
  Resource,
  ResourceDetector,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { ConfigurationModel, mergeResourceAttributesConfig } from '@opentelemetry/sdk-config';
import { ComponentProviderRegistry } from '@opentelemetry/sdk-node';

export const serviceNameDetectorName = 'dash0_service_name';
export const compositeDetectorName = 'dash0_resource_detection';
const xrayPropagatorName = 'xray';

/** A cloud detector, such as dash0_aws, which ranks above upstream's detectors and runs without being named. */
export interface CloudDetectorTier {
  /** The detector's name in a configuration file, e.g. dash0_aws. */
  name: string;
  /** The name of the upstream detector it replaces, e.g. aws. */
  upstreamName: string;
  detector: ResourceDetector;
  /** Whether the detector runs, i.e. unless its opt-out variable is false. */
  enabled: boolean;
  /** Returns the upstream detectors that an entry naming upstreamName still runs, e.g. Lambda and Elastic Beanstalk. */
  upstreamKept: () => ResourceDetector[];
  /** Returns the line to log for an entry naming upstreamName, or undefined if that entry replaces nothing. */
  upstreamReplacedMessage: () => string | undefined;
  /** Returns the line to log for an entry naming the detector while it is disabled. */
  disabledButNamedMessage: () => string;
}

export interface DeclarativeConfigOptions {
  /** The Dash0 resource detectors that a file can name, other than the cloud detectors, by name. */
  detectors: Record<string, ResourceDetector>;
  clouds: CloudDetectorTier[];
  /** Logs one line. */
  log: (line: string) => void;
}

export interface DeclarativeConfig {
  componentProviderRegistry: ComponentProviderRegistry;
  customizeConfig: (config: ConfigurationModel) => void;
}

interface DetectionPlan {
  /** The detector entries that upstream builds, in file order. */
  upstreamEntries: [string, unknown][];
  /** The Dash0 detectors the file names, other than the cloud detectors, in file order. */
  requested: string[];
  /** The enabled cloud detectors whose upstream counterpart the file names. */
  upstreamReplaced: Set<CloudDetectorTier>;
  /** Whether the file sets a service.name of its own that is not an unknown_service placeholder. */
  fileSetsServiceName: boolean;
}

/**
 * Returns the component provider registry and the configuration hook for startNodeSdk. Each call returns a new pair,
 * customizeConfig passes the file's detector list to the composite detector.
 */
export function createDeclarativeConfig(options: DeclarativeConfigOptions): DeclarativeConfig {
  let plan: DetectionPlan | undefined;

  const componentProviderRegistry: ComponentProviderRegistry = {
    ExperimentalResourceDetector: {
      [compositeDetectorName]: registry => {
        if (!plan) {
          return { detect: () => ({}) };
        }
        return compositeDetector(registry, plan, options);
      },
    },
    TextMapPropagator: {
      [xrayPropagatorName]: (): TextMapPropagator => new AWSXRayPropagator(),
    },
  };

  const customizeConfig = (config: ConfigurationModel) => {
    defaultSamplerToAlwaysOn(config);
    plan = planDetection(config, options);
  };

  return { componentProviderRegistry, customizeConfig };
}

/** Sets tracer_provider.sampler to always_on if the file has a tracer_provider without a sampler. */
export function defaultSamplerToAlwaysOn(config: ConfigurationModel) {
  const tracerProvider = config.tracer_provider;
  if (tracerProvider != null && typeof tracerProvider === 'object' && tracerProvider.sampler == null) {
    tracerProvider.sampler = { always_on: {} };
  }
}

/**
 * Replaces the file's detector list with the composite detector if there is anything for it to do, and returns what it
 * has to run. Returns undefined and leaves the file alone otherwise.
 */
function planDetection(config: ConfigurationModel, options: DeclarativeConfigOptions): DetectionPlan | undefined {
  const { clouds, log } = options;
  const detection = config.resource?.['detection/development'];
  const plan: DetectionPlan = {
    upstreamEntries: [],
    requested: [],
    upstreamReplaced: new Set(),
    fileSetsServiceName: false,
  };
  const messages = new Map<CloudDetectorTier, string[]>(clouds.map(cloud => [cloud, []]));
  let dropped = false;
  for (const entry of detection?.detectors ?? []) {
    const keys = entry != null && typeof entry === 'object' ? Object.keys(entry) : [];
    const name = keys.length === 1 ? keys[0] : undefined;
    const named = clouds.find(cloud => cloud.name === name);
    const upstream = clouds.find(cloud => cloud.enabled && cloud.upstreamName === name);
    if (named) {
      if (!named.enabled) {
        dropped = true;
        messages.get(named)?.push(named.disabledButNamedMessage());
      }
    } else if (upstream) {
      plan.upstreamReplaced.add(upstream);
      const message = upstream.upstreamReplacedMessage();
      if (message !== undefined) {
        messages.get(upstream)?.push(message);
      }
    } else if (name !== undefined && Object.prototype.hasOwnProperty.call(options.detectors, name)) {
      plan.requested.push(name);
    } else if (name !== undefined) {
      plan.upstreamEntries.push([name, (entry as Record<string, unknown>)[name]]);
    } else {
      // Upstream rejects an entry with more than one key, so leave the file alone and let it.
      return undefined;
    }
  }
  [...messages.values()].flat().forEach(log);
  if (plan.requested.length === 0 && !clouds.some(cloud => cloud.enabled)) {
    if (dropped && detection) {
      detection.detectors = detection.detectors?.filter(entry => !clouds.some(cloud => cloud.name in entry));
    }
    return undefined;
  }

  const resource = (config.resource ??= {});
  const fileServiceName = fileAttributes(resource).get('service.name');
  if (fileServiceName != null && String(fileServiceName).startsWith('unknown_service')) {
    // The fallback replaces an unknown_service placeholder, which the file's attributes would rank above otherwise.
    removeFileAttribute(resource, 'service.name');
  } else if (fileServiceName != null) {
    plan.fileSetsServiceName = true;
  }
  resource['detection/development'] = {
    ...detection,
    detectors: [{ [compositeDetectorName]: {} }],
  };
  return plan;
}

function fileAttributes(resource: NonNullable<ConfigurationModel['resource']>): Map<string, unknown> {
  const attributes = mergeResourceAttributesConfig(resource.attributes, resource.attributes_list) ?? [];
  return new Map(attributes.filter(attribute => attribute.value != null).map(({ name, value }) => [name, value]));
}

function removeFileAttribute(resource: NonNullable<ConfigurationModel['resource']>, key: string) {
  if (resource.attributes) {
    resource.attributes = resource.attributes.filter(attribute => attribute.name !== key);
    if (resource.attributes.length === 0) {
      delete resource.attributes;
    }
  }
  if (resource.attributes_list) {
    resource.attributes_list = resource.attributes_list
      .split(',')
      .filter(pair => pair.split('=')[0].trim() !== key)
      .join(',');
  }
}

function compositeDetector(
  registry: ComponentProviderRegistry,
  plan: DetectionPlan,
  options: DeclarativeConfigOptions,
): ResourceDetector {
  const upstream: ResourceDetector[] = [];
  for (const [name, properties] of plan.upstreamEntries) {
    const provider = registry.ExperimentalResourceDetector?.[name];
    if (provider) {
      upstream.push(provider(registry, properties as any));
    } else {
      diag.warn(`unknown ExperimentalResourceDetector name in configuration: "${name}" (skipping)`);
    }
  }
  return {
    detect: () => detectedResourceOf(detectRanked(upstream, plan, options)),
  };
}

function detectRanked(upstream: ResourceDetector[], plan: DetectionPlan, options: DeclarativeConfigOptions): Resource {
  const { detectors, clouds } = options;
  let resource = upstream.length > 0 ? detectResources({ detectors: upstream }) : emptyResource();

  const lowPrecedence = plan.requested.filter(name => name !== serviceNameDetectorName).map(name => detectors[name]);
  if (lowPrecedence.length > 0) {
    resource = detectResources({ detectors: lowPrecedence }).merge(resource);
  }

  for (const cloud of clouds.filter(({ enabled }) => enabled)) {
    // Later detectors win, so the cloud detector outranks the upstream detectors it keeps, e.g. cloud.platform on
    // Beanstalk.
    const cloudDetectors = [...(plan.upstreamReplaced.has(cloud) ? cloud.upstreamKept() : []), cloud.detector];
    resource = resource.merge(detectResources({ detectors: cloudDetectors }));
  }

  if (plan.requested.includes(serviceNameDetectorName) && !plan.fileSetsServiceName && !hasServiceName(resource)) {
    // Only service.name outranks upstream. Everything else the fallback detects, e.g. service.version, stays below.
    const fallback = detectResources({ detectors: [detectors[serviceNameDetectorName]] });
    const serviceName = fallback.getRawAttributes().find(([key]) => key === 'service.name');
    resource = fallback.merge(resource);
    if (serviceName !== undefined) {
      resource = resource.merge(resourceFromAttributes({ 'service.name': serviceName[1] }));
    }
  }
  return resource;
}

function hasServiceName(resource: Resource): boolean {
  // An asynchronous service.name counts as set.
  return resource.getRawAttributes().some(([key, value]) => key === 'service.name' && value != null);
}

/**
 * Returns the attributes of the resource as a detector result. For each key, the first entry that is not null wins,
 * as in Resource.attributes, also when some of the entries are still pending.
 */
export function detectedResourceOf(resource: Resource): DetectedResource {
  const entries = new Map<string, unknown[]>();
  for (const [key, value] of resource.getRawAttributes()) {
    const values = entries.get(key);
    if (values) {
      values.push(value);
    } else {
      entries.set(key, [value]);
    }
  }
  const attributes: DetectedResourceAttributes = {};
  for (const [key, values] of entries) {
    if (values.some(isPromiseLike)) {
      attributes[key] = firstSettled(values);
    } else {
      attributes[key] = values.find(value => value != null) as AttributeValue | undefined;
    }
  }
  return { attributes };
}

async function firstSettled(values: unknown[]): Promise<AttributeValue | undefined> {
  for (const value of values) {
    let settled: unknown;
    try {
      settled = await value;
    } catch {
      continue;
    }
    if (settled != null) {
      return settled as AttributeValue;
    }
  }
  return undefined;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value != null && typeof (value as PromiseLike<unknown>).then === 'function';
}
