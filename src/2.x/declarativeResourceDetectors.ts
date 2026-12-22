// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// Lets a declarative configuration file opt in to the Dash0 resource detectors by name, e.g.
//
//   resource:
//     detection/development:
//       detectors:
//         - host: {}
//         - dash0_kubernetes: {}
//
// Upstream's startNodeSDK only knows a fixed set of detector names and rejects any other name, failing the whole SDK
// setup. The sanctioned extension point for third-party detectors is the ComponentProvider SPI, which
// OpenTelemetry JS does not implement yet (https://github.com/open-telemetry/opentelemetry-js/issues/5825). Until it
// does, we wrap sdk-node's internal createResourceFromConfig: the dash0_* entries are removed from the detector list
// before upstream sees it, and we run those detectors ourselves. The same names can be registered through the SPI
// once it exists. The cloud detectors dash0_aws and dash0_gcp are the exception to opting in: each runs unless its
// opt-out variable is false, whether the file names it or not.
//
// This depends on sdk-node internals, which is why @opentelemetry/sdk-node is pinned to an exact version, and why the
// integration tests cover a configuration file that names these detectors.

import { detectResources, Resource, ResourceDetector, resourceFromAttributes } from '@opentelemetry/resources';

import { patchCreateFromConfigExport } from './sdkNodeCreateFromConfig';

export const serviceNameDetectorName = 'dash0_service_name';

export type CreateResourceFromConfig = (resourceConfig?: any, ...rest: unknown[]) => Resource;

/** A cloud detector, such as dash0_aws, which ranks above upstream's detectors and runs without being named. */
export interface CloudDetectorTier {
  /** The detector's name in a configuration file, e.g. dash0_aws. */
  name: string;
  /** The name of the upstream detector it replaces, e.g. aws, which upstream rejects in a configuration file. */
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
  /** Logs one line. */
  log: (line: string) => void;
}

/**
 * Wraps sdk-node's createResourceFromConfig so that the given detectors can be named in a configuration file.
 *
 * Attributes from these detectors rank below everything upstream produces, i.e. below the file's own attributes and
 * upstream's detectors, with one exception: the service.name from the service name fallback replaces the SDK's
 * unknown_service default. It only applies when upstream did not produce any other service name.
 *
 * Attributes from the cloud detectors rank above upstream's detectors, so that host.id is the instance ID, and below
 * the file's own attributes. Each runs while enabled, whether the file names it or not. While disabled, an entry naming
 * it is dropped with a warning. While enabled, an entry naming the upstream detector it replaces, which upstream would
 * reject, runs as the cloud detector plus the upstream detectors it keeps.
 */
export function wrapCreateResourceFromConfig(
  original: CreateResourceFromConfig,
  detectors: Record<string, ResourceDetector>,
  clouds: CloudDetectorTier[] = [],
): CreateResourceFromConfig {
  return (resourceConfig, ...rest) => {
    const detection = resourceConfig?.['detection/development'];
    const requested: string[] = [];
    const remaining: unknown[] = [];
    const dropped = new Map<CloudDetectorTier, number>();
    const upstreamReplaced = new Map<CloudDetectorTier, number>();
    const increment = (counts: Map<CloudDetectorTier, number>, cloud: CloudDetectorTier) =>
      counts.set(cloud, (counts.get(cloud) ?? 0) + 1);
    for (const entry of detection?.detectors ?? []) {
      // Entries with more than one key go to upstream unchanged, which rejects them.
      const keys = entry != null && typeof entry === 'object' ? Object.keys(entry) : [];
      const name = keys.length === 1 ? keys[0] : undefined;
      const named = clouds.find(cloud => cloud.name === name);
      const upstream = clouds.find(cloud => cloud.enabled && cloud.upstreamName === name);
      if (named) {
        if (!named.enabled) {
          increment(dropped, named);
        }
      } else if (upstream) {
        increment(upstreamReplaced, upstream);
      } else if (name !== undefined && Object.prototype.hasOwnProperty.call(detectors, name)) {
        requested.push(name);
      } else {
        remaining.push(entry);
      }
    }
    const enabledClouds = clouds.filter(cloud => cloud.enabled);
    if (requested.length === 0 && enabledClouds.length === 0 && dropped.size === 0) {
      return original(resourceConfig, ...rest);
    }
    for (const cloud of clouds) {
      for (let i = 0; i < (dropped.get(cloud) ?? 0); i++) {
        cloud.log(cloud.disabledButNamedMessage());
      }
      for (let i = 0; i < (upstreamReplaced.get(cloud) ?? 0); i++) {
        const message = cloud.upstreamReplacedMessage();
        if (message !== undefined) {
          cloud.log(message);
        }
      }
    }

    const upstreamResource = original(
      detection
        ? { ...resourceConfig, 'detection/development': { ...detection, detectors: remaining } }
        : resourceConfig,
      ...rest,
    );

    const lowPrecedence = requested.filter(name => name !== serviceNameDetectorName).map(name => detectors[name]);
    let resource =
      lowPrecedence.length > 0
        ? detectResources({ detectors: lowPrecedence }).merge(upstreamResource)
        : upstreamResource;

    if (enabledClouds.length > 0) {
      const fileKeys = fileAttributeKeys(original, resourceConfig);
      for (const cloud of enabledClouds) {
        // Later detectors win, so the cloud detector outranks the upstream detectors it keeps, e.g. cloud.platform on
        // Beanstalk.
        const cloudDetectors = [...(upstreamReplaced.has(cloud) ? cloud.upstreamKept() : []), cloud.detector];
        for (const detector of cloudDetectors) {
          const attributes = detectResources({ detectors: [detector] })
            .getRawAttributes()
            .filter(([key]) => !fileKeys.has(key));
          resource = resource.merge(resourceFromAttributes(Object.fromEntries(attributes)));
        }
      }
    }

    if (requested.includes(serviceNameDetectorName) && hasDefaultServiceName(resource)) {
      // Only service.name outranks upstream, to replace the unknown_service default. Everything else the fallback
      // detects, e.g. service.version, stays below the file's attributes.
      const fallback = detectResources({ detectors: [detectors[serviceNameDetectorName]] });
      const serviceName = fallback.getRawAttributes().find(([key]) => key === 'service.name');
      resource = fallback.merge(resource);
      if (serviceName !== undefined) {
        resource = resource.merge(resourceFromAttributes({ 'service.name': serviceName[1] }));
      }
    }
    return resource;
  };
}

/**
 * Returns the keys of the file's attributes and attributes_list, as upstream reads them, along with the SDK's default
 * keys (service.name and telemetry.sdk.*). Runs no detector.
 */
function fileAttributeKeys(original: CreateResourceFromConfig, resourceConfig: any): Set<string> {
  if (resourceConfig?.attributes == null && resourceConfig?.attributes_list == null) {
    return new Set();
  }
  const fileResource = original({
    attributes: resourceConfig.attributes,
    attributes_list: resourceConfig.attributes_list,
  });
  return new Set(fileResource.getRawAttributes().map(([key]) => key));
}

function hasDefaultServiceName(resource: Resource): boolean {
  // Read the raw attributes rather than resource.attributes, which logs an error while asynchronous attributes, e.g.
  // from upstream's host detector, are still pending. As in resource.attributes, the first non-null entry for a key
  // wins.
  const entry = resource.getRawAttributes().find(([key, value]) => key === 'service.name' && value != null);
  if (entry === undefined) {
    return true;
  }
  const serviceName = entry[1];
  if (serviceName instanceof Promise) {
    // Set by an asynchronous detector; assume it is a real service name.
    return false;
  }
  return String(serviceName).startsWith('unknown_service');
}

/**
 * Patches sdk-node so that the given detectors can be named in a configuration file. Returns an error message if
 * sdk-node does not have the expected shape, in which case nothing is patched.
 */
export function installDeclarativeResourceDetectors(
  detectors: Record<string, ResourceDetector>,
  clouds: CloudDetectorTier[] = [],
): string | undefined {
  return patchCreateFromConfigExport<CreateResourceFromConfig>('createResourceFromConfig', original =>
    wrapCreateResourceFromConfig(original, detectors, clouds),
  );
}
