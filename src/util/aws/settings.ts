// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { hasOptedOut } from '../environment';

export const awsDetectorName = 'dash0_aws';
export const upstreamAwsDetectorName = 'aws';
export const awsOptOutVariable = 'DASH0_AWS_RESOURCE_DETECTION';

/** Returns whether dash0_aws runs by default, i.e. unless DASH0_AWS_RESOURCE_DETECTION=false. */
export function awsDetectionEnabled(): boolean {
  return !hasOptedOut(awsOptOutVariable);
}

// The upstream detectors dash0_aws replaces, by class name, which both SDK lines share. The Lambda and Elastic Beanstalk
// detectors stay: nothing else sets their attributes.
const replacedUpstreamDetectorClasses = new Set(['AwsEc2Detector', 'AwsEcsDetector', 'AwsEksDetector']);

/** Returns whether the given detector is an upstream EC2, ECS or EKS detector, which dash0_aws replaces. */
export function isReplacedUpstreamAwsDetector(detector: unknown): boolean {
  const name = (detector as { constructor?: { name?: string } } | null)?.constructor?.name;
  return name !== undefined && replacedUpstreamDetectorClasses.has(name);
}

/** Returns the OTEL_NODE_RESOURCE_DETECTORS entries that can name the upstream EC2, ECS and EKS detectors. */
export function upstreamAwsEntries(value: string): string[] {
  return [...new Set(value.split(',').filter(name => name === upstreamAwsDetectorName || name === 'all'))];
}

/**
 * Returns the detectors without the upstream EC2, ECS and EKS detectors, and logs one line per entry of
 * OTEL_NODE_RESOURCE_DETECTORS that named them.
 */
export function withoutReplacedUpstreamAwsDetectors<T>(
  detectors: T[],
  configured: string,
  log: (line: string) => void,
): T[] {
  const kept = detectors.filter(detector => !isReplacedUpstreamAwsDetector(detector));
  if (kept.length < detectors.length) {
    for (const entry of upstreamAwsEntries(configured)) {
      log(upstreamAwsReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', entry));
    }
  }
  return kept;
}

/** Returns the log line for an upstream detector entry whose EC2, ECS and EKS detectors dash0_aws replaces. */
export function upstreamAwsReplacedMessage(where: string, entry: string): string {
  return `${where} names the upstream ${entry} resource detector; using ${awsDetectorName} in place of its EC2, ECS and EKS detectors. Set ${awsOptOutVariable}=false to keep them.`;
}

/** Returns the log line for a dash0_aws entry in a configuration file that the opt-out variable drops. */
export function awsDisabledButNamedMessage(): string {
  return `The configuration file names ${awsDetectorName}, but ${awsOptOutVariable}=false turns it off.`;
}

/** Returns the attribute keys OTEL_RESOURCE_ATTRIBUTES sets. */
export function resourceAttributeKeysFromEnvironment(env: Record<string, string | undefined>): Set<string> {
  const keys = new Set<string>();
  for (const pair of (env.OTEL_RESOURCE_ATTRIBUTES ?? '').split(',')) {
    const separator = pair.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const key = pair.substring(0, separator).trim();
    try {
      keys.add(decodeURIComponent(key));
    } catch {
      keys.add(key);
    }
  }
  return keys;
}
