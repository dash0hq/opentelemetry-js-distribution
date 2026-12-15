// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// Helpers shared by the cloud resource detectors (dash0_aws, dash0_gcp).

import fs from 'node:fs';
import path from 'node:path';

const kubernetesHostsHeader = '# Kubernetes-managed hosts file';

/**
 * Returns whether the process runs in a Kubernetes pod: /etc/hosts starts with the kubelet's header, or
 * KUBERNETES_SERVICE_HOST is set.
 */
export function isKubernetes(root: string, env: Record<string, string | undefined>): boolean {
  if (trimmed(env.KUBERNETES_SERVICE_HOST)) {
    return true;
  }
  const hosts = readFile(root, '/etc/hosts');
  return hosts !== undefined && hosts.startsWith(kubernetesHostsHeader);
}

/** Reads the file at the given absolute path below root, or returns undefined if it cannot be read. */
export function readFile(root: string, absolutePath: string): string | undefined {
  try {
    return fs.readFileSync(path.join(root, absolutePath), 'utf8');
  } catch {
    return undefined;
  }
}

/** Runs the given function and resolves to the fallback if it throws or rejects. */
export async function safely<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch {
    return fallback;
  }
}

/** Returns the value without surrounding whitespace, or undefined if that leaves nothing. */
export function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result ? result : undefined;
}
