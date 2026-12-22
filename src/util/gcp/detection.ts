// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// GCP resource detection for the dash0_gcp detector, independent of the OpenTelemetry SDK version.
//
// detectGcp decides the platform from local state only (files and environment variables), in this order, and stops at
// the first match:
//
//   1. Kubernetes: add nothing, the Dash0 operator sets the attributes.
//   2. Cloud Functions (1st gen), App Engine, Cloud Run worker pools and instances: add nothing, the upstream GCP
//      detector stays.
//   3. Cloud Run job.
//   4. Cloud Run service, which includes Cloud Run functions.
//   5. Compute Engine: the DMI product name starts with Google.
//
// No network call happens before the platform is known. Cloud Run and Compute Engine then need the metadata server
// for the project ID and the rest. All inputs are injected, so tests run against a fake filesystem root and a fake
// metadata client.

import { isKubernetes, readFile, safely, trimmed } from '../cloudDetection';

export type GcpAttributes = Record<string, string | number>;

export interface GcpDetectionInputs {
  /** Directory that absolute paths such as /etc/hosts resolve against; '/' outside tests. */
  root: string;
  env: Record<string, string | undefined>;
  metadata: GcpMetadataClient;
}

export interface GcpMetadataClient {
  /**
   * Fetches the given paths, relative to /computeMetadata/v1/, from the metadata server at baseUrl, all at once and
   * within one deadline. Resolves to the trimmed body of each path that answered. Never rejects.
   */
  get(baseUrl: string, paths: readonly string[]): Promise<Record<string, string>>;
}

export interface GcpDetection {
  /** Attributes known from local state. */
  attributes: GcpAttributes;
  /** Attributes that need the metadata server. Absent when no call is needed. Never rejects. */
  pending?: Promise<GcpAttributes>;
}

/** Where the process runs, as far as dash0_gcp is concerned. */
export type GcpPlatform = 'kubernetes' | 'out_of_scope' | 'cloud_run_job' | 'cloud_run_service' | 'compute_engine';

export const ATTR_CLOUD_PROVIDER = 'cloud.provider';
export const ATTR_CLOUD_PLATFORM = 'cloud.platform';
export const ATTR_CLOUD_REGION = 'cloud.region';
export const ATTR_CLOUD_AVAILABILITY_ZONE = 'cloud.availability_zone';
export const ATTR_CLOUD_ACCOUNT_ID = 'cloud.account.id';
export const ATTR_CLOUD_RESOURCE_ID = 'cloud.resource_id';
export const ATTR_HOST_ID = 'host.id';
export const ATTR_HOST_NAME = 'host.name';
export const ATTR_HOST_TYPE = 'host.type';
export const ATTR_HOST_IMAGE_NAME = 'host.image.name';
export const ATTR_FAAS_NAME = 'faas.name';
export const ATTR_FAAS_VERSION = 'faas.version';
export const ATTR_FAAS_INSTANCE = 'faas.instance';
export const ATTR_GCP_CLOUD_RUN_JOB_EXECUTION = 'gcp.cloud_run.job.execution';
export const ATTR_GCP_CLOUD_RUN_JOB_TASK_INDEX = 'gcp.cloud_run.job.task_index';
export const ATTR_GCP_GCE_INSTANCE_NAME = 'gcp.gce.instance.name';
export const ATTR_GCP_GCE_INSTANCE_HOSTNAME = 'gcp.gce.instance.hostname';
export const ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_NAME = 'gcp.gce.instance_group_manager.name';
export const ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_ZONE = 'gcp.gce.instance_group_manager.zone';
export const ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_REGION = 'gcp.gce.instance_group_manager.region';

/** Every attribute key detectGcp can set. */
export const GCP_ATTRIBUTE_KEYS: readonly string[] = [
  ATTR_CLOUD_PROVIDER,
  ATTR_CLOUD_PLATFORM,
  ATTR_CLOUD_REGION,
  ATTR_CLOUD_AVAILABILITY_ZONE,
  ATTR_CLOUD_ACCOUNT_ID,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_HOST_ID,
  ATTR_HOST_NAME,
  ATTR_HOST_TYPE,
  ATTR_HOST_IMAGE_NAME,
  ATTR_FAAS_NAME,
  ATTR_FAAS_VERSION,
  ATTR_FAAS_INSTANCE,
  ATTR_GCP_CLOUD_RUN_JOB_EXECUTION,
  ATTR_GCP_CLOUD_RUN_JOB_TASK_INDEX,
  ATTR_GCP_GCE_INSTANCE_NAME,
  ATTR_GCP_GCE_INSTANCE_HOSTNAME,
  ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_NAME,
  ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_ZONE,
  ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_REGION,
];

const productNameFile = '/sys/class/dmi/id/product_name';
const defaultMetadataHost = '169.254.169.254';

const projectIdPath = 'project/project-id';
const instanceIdPath = 'instance/id';
const instanceRegionPath = 'instance/region';
const instanceZonePath = 'instance/zone';
const instanceNamePath = 'instance/name';
const instanceHostnamePath = 'instance/hostname';
const instanceMachineTypePath = 'instance/machine-type';
const instanceImagePath = 'instance/image';
const instanceCreatedByPath = 'instance/attributes/created-by';

const cloudRunPaths = [projectIdPath, instanceIdPath, instanceRegionPath];
const computeEnginePaths = [
  projectIdPath,
  instanceIdPath,
  instanceZonePath,
  instanceNamePath,
  instanceHostnamePath,
  instanceMachineTypePath,
  instanceImagePath,
  instanceCreatedByPath,
];

// https://cloud.google.com/compute/docs/instance-groups/getting-info-about-migs#checking_if_a_vm_instance_is_part_of_a_mig
const createdByMigPattern = /^projects\/[^/]+\/(zones|regions)\/([^/]+)\/instanceGroupManagers\/([^/]+)$/;

/** Detects the GCP platform the process runs on and the attributes that describe it. */
export function detectGcp(inputs: GcpDetectionInputs): GcpDetection {
  const env = inputs.env;
  switch (gcpPlatform(inputs)) {
    case 'cloud_run_job':
      return detectCloudRun(inputs, 'jobs', {
        [ATTR_FAAS_NAME]: trimmed(env.CLOUD_RUN_JOB),
        [ATTR_GCP_CLOUD_RUN_JOB_EXECUTION]: trimmed(env.CLOUD_RUN_EXECUTION),
        [ATTR_GCP_CLOUD_RUN_JOB_TASK_INDEX]: parseTaskIndex(env.CLOUD_RUN_TASK_INDEX),
      });
    case 'cloud_run_service':
      return detectCloudRun(inputs, 'services', {
        [ATTR_FAAS_NAME]: trimmed(env.K_SERVICE),
        [ATTR_FAAS_VERSION]: trimmed(env.K_REVISION),
      });
    case 'compute_engine':
      return detectComputeEngine(inputs);
    default:
      return { attributes: {} };
  }
}

/** Returns the platform from local state only, by the first check that matches, or undefined if none does. */
export function gcpPlatform({ root, env }: Pick<GcpDetectionInputs, 'root' | 'env'>): GcpPlatform | undefined {
  if (isKubernetes(root, env)) {
    return 'kubernetes';
  }
  const isSet = (name: string) => trimmed(env[name]) !== undefined;
  if (
    (isSet('FUNCTION_TARGET') && !isSet('K_CONFIGURATION')) ||
    isSet('GAE_SERVICE') ||
    isSet('CLOUD_RUN_WORKER_POOL') ||
    isSet('CLOUD_RUN_INSTANCE')
  ) {
    return 'out_of_scope';
  }
  if (isSet('CLOUD_RUN_JOB')) {
    return 'cloud_run_job';
  }
  if (isSet('K_SERVICE') && isSet('K_CONFIGURATION')) {
    return 'cloud_run_service';
  }
  if (trimmed(readFile(root, productNameFile))?.startsWith('Google')) {
    return 'compute_engine';
  }
  return undefined;
}

function detectCloudRun(
  inputs: GcpDetectionInputs,
  collection: 'services' | 'jobs',
  fromEnv: Record<string, string | number | undefined>,
): GcpDetection {
  const attributes: GcpAttributes = {
    [ATTR_CLOUD_PROVIDER]: 'gcp',
    [ATTR_CLOUD_PLATFORM]: 'gcp_cloud_run',
  };
  for (const [key, value] of Object.entries(fromEnv)) {
    if (value !== undefined) {
      attributes[key] = value;
    }
  }
  const name = attributes[ATTR_FAAS_NAME];
  const pending = safely(async () => {
    const metadata = await inputs.metadata.get(metadataBaseUrl(inputs.env), cloudRunPaths);
    const resolved: GcpAttributes = {};
    const project = metadata[projectIdPath];
    const region = lastSegment(metadata[instanceRegionPath]);
    setIfDefined(resolved, ATTR_CLOUD_ACCOUNT_ID, project);
    setIfDefined(resolved, ATTR_CLOUD_REGION, region);
    setIfDefined(resolved, ATTR_FAAS_INSTANCE, metadata[instanceIdPath]);
    if (project && region && name) {
      resolved[ATTR_CLOUD_RESOURCE_ID] =
        `//run.googleapis.com/projects/${project}/locations/${region}/${collection}/${name}`;
    }
    return resolved;
  }, {});
  return { attributes, pending };
}

function detectComputeEngine(inputs: GcpDetectionInputs): GcpDetection {
  const pending = safely(async () => {
    const metadata = await inputs.metadata.get(metadataBaseUrl(inputs.env), computeEnginePaths);
    const resolved: GcpAttributes = {};
    const project = metadata[projectIdPath];
    const zone = lastSegment(metadata[instanceZonePath]);
    const name = metadata[instanceNamePath];
    setIfDefined(resolved, ATTR_CLOUD_ACCOUNT_ID, project);
    setIfDefined(resolved, ATTR_CLOUD_AVAILABILITY_ZONE, zone);
    setIfDefined(resolved, ATTR_CLOUD_REGION, regionOfZone(zone));
    if (project && zone && name) {
      resolved[ATTR_CLOUD_RESOURCE_ID] = `//compute.googleapis.com/projects/${project}/zones/${zone}/instances/${name}`;
    }
    setIfDefined(resolved, ATTR_HOST_ID, metadata[instanceIdPath]);
    setIfDefined(resolved, ATTR_HOST_NAME, name);
    setIfDefined(resolved, ATTR_GCP_GCE_INSTANCE_NAME, name);
    setIfDefined(resolved, ATTR_GCP_GCE_INSTANCE_HOSTNAME, metadata[instanceHostnamePath]);
    setIfDefined(resolved, ATTR_HOST_TYPE, lastSegment(metadata[instanceMachineTypePath]));
    setIfDefined(resolved, ATTR_HOST_IMAGE_NAME, lastSegment(metadata[instanceImagePath]));
    const mig = createdByMigPattern.exec(metadata[instanceCreatedByPath] ?? '');
    if (mig) {
      const [, locationType, location, migName] = mig;
      resolved[ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_NAME] = migName;
      resolved[
        locationType === 'zones' ? ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_ZONE : ATTR_GCP_GCE_INSTANCE_GROUP_MANAGER_REGION
      ] = location;
    }
    return resolved;
  }, {});
  return {
    attributes: {
      [ATTR_CLOUD_PROVIDER]: 'gcp',
      [ATTR_CLOUD_PLATFORM]: 'gcp_compute_engine',
    },
    pending,
  };
}

/** Returns the metadata server's base URL from GCE_METADATA_HOST (a host or host:port), or the link-local address. */
function metadataBaseUrl(env: Record<string, string | undefined>): string {
  return `http://${trimmed(env.GCE_METADATA_HOST) ?? defaultMetadataHost}`;
}

/** Returns the region a zone such as us-central1-a belongs to. */
function regionOfZone(zone: string | undefined): string | undefined {
  const dash = zone?.lastIndexOf('-') ?? -1;
  return dash > 0 ? zone!.substring(0, dash) : undefined;
}

function parseTaskIndex(value: string | undefined): number | undefined {
  const index = trimmed(value);
  if (index === undefined || !/^-?\d+$/.test(index)) {
    return undefined;
  }
  const parsed = Number(index);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function lastSegment(value: string | undefined): string | undefined {
  return trimmed(value?.substring(value.lastIndexOf('/') + 1));
}

function setIfDefined(attributes: GcpAttributes, key: string, value: string | undefined) {
  if (value) {
    attributes[key] = value;
  }
}
