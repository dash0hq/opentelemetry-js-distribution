// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { gcpPlatform } from './detection';
import { hasOptedOut } from '../environment';

export const gcpDetectorName = 'dash0_gcp';
export const upstreamGcpDetectorName = 'gcp';
export const gcpOptOutVariable = 'DASH0_GCP_RESOURCE_DETECTION';

/** Returns whether dash0_gcp runs by default, i.e. unless DASH0_GCP_RESOURCE_DETECTION=false. */
export function gcpDetectionEnabled(): boolean {
  return !hasOptedOut(gcpOptOutVariable);
}

/**
 * Returns whether dash0_gcp takes the place of the upstream GCP detector: while it is on, except on the GCP platforms
 * it leaves to upstream (Cloud Functions 1st gen, App Engine, Cloud Run worker pools and instances).
 */
export function replacesUpstreamGcpDetector(
  root = '/',
  env: Record<string, string | undefined> = process.env,
): boolean {
  return gcpDetectionEnabled() && gcpPlatform({ root, env }) !== 'out_of_scope';
}

/** Returns whether the given detector is the upstream GCP detector, by its class name, which both SDK lines share. */
export function isUpstreamGcpDetector(detector: unknown): boolean {
  return (detector as { constructor?: { name?: string } } | null)?.constructor?.name === 'GcpDetector';
}

/** Returns the OTEL_NODE_RESOURCE_DETECTORS entries that can name the upstream GCP detector. */
export function upstreamGcpEntries(value: string): string[] {
  return [...new Set(value.split(',').filter(name => name === upstreamGcpDetectorName || name === 'all'))];
}

/**
 * Returns the detectors without the upstream GCP detector, and logs one line per entry of OTEL_NODE_RESOURCE_DETECTORS
 * that named it.
 */
export function withoutUpstreamGcpDetector<T>(detectors: T[], configured: string, log: (line: string) => void): T[] {
  const kept = detectors.filter(detector => !isUpstreamGcpDetector(detector));
  if (kept.length < detectors.length) {
    for (const entry of upstreamGcpEntries(configured)) {
      log(upstreamGcpReplacedMessage('OTEL_NODE_RESOURCE_DETECTORS', entry));
    }
  }
  return kept;
}

/** Returns the log line for an upstream detector entry whose GCP detector dash0_gcp replaces. */
export function upstreamGcpReplacedMessage(where: string, entry: string): string {
  return `${where} names the upstream ${entry} resource detector; using ${gcpDetectorName} in place of the upstream GCP detector. Set ${gcpOptOutVariable}=false to keep it.`;
}

/** Returns the log line for a dash0_gcp entry in a configuration file that the opt-out variable drops. */
export function gcpDisabledButNamedMessage(): string {
  return `The configuration file names ${gcpDetectorName}, but ${gcpOptOutVariable}=false turns it off.`;
}
