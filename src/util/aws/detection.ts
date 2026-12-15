// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// AWS resource detection for the dash0_aws detector, independent of the OpenTelemetry SDK version.
//
// detectAws decides the platform from local state only (files and environment variables), in this order, and stops at
// the first match:
//
//   1. Kubernetes: add nothing, the Dash0 operator sets the attributes.
//   2. Lambda: add nothing, the upstream Lambda detector covers it.
//   3. ECS: one round of calls to the task metadata endpoint.
//   4. EC2: DMI files and cloud-init's instance-data.json, then IMDSv2 only for what the files lack.
//
// No network call happens before the platform is known. All inputs are injected, so tests run against a fake
// filesystem root and a fake metadata client.

import fs from 'node:fs';
import path from 'node:path';

export type AwsAttributes = Record<string, string | string[]>;

export interface AwsDetectionInputs {
  /** Directory that absolute paths such as /etc/hosts resolve against; '/' outside tests. */
  root: string;
  env: Record<string, string | undefined>;
  metadata: AwsMetadataClient;
}

export interface AwsMetadataClient {
  /**
   * Fetches the container metadata document (the URI itself) and the task metadata document (`${uri}/task`) from the
   * ECS task metadata endpoint v4. Resolves undefined if either call fails.
   */
  ecsMetadata(uri: string): Promise<EcsMetadata | undefined>;
  /**
   * Fetches what the request asks for from IMDSv2 at the given endpoint, with one token call. Resolves to what it got
   * before a call failed.
   */
  imds(endpoint: string, request: ImdsRequest): Promise<ImdsMetadata>;
}

/** The IMDS documents to fetch. */
export interface ImdsRequest {
  identityDocument: boolean;
  hostname: boolean;
  partition: boolean;
}

export interface EcsMetadata {
  container: unknown;
  task: unknown;
}

export interface ImdsMetadata {
  /** The instance identity document, from /latest/dynamic/instance-identity/document, if that call succeeded. */
  identityDocument?: unknown;
  /** From /latest/meta-data/hostname, if that call succeeded. */
  hostname?: string;
  /** From /latest/meta-data/services/partition, if that call succeeded. */
  partition?: string;
}

export interface AwsDetection {
  /** Attributes known from local state. */
  attributes: AwsAttributes;
  /** Attributes that need a metadata call. Absent when no call is needed. Never rejects. */
  pending?: Promise<AwsAttributes>;
}

export const ATTR_CLOUD_PROVIDER = 'cloud.provider';
export const ATTR_CLOUD_PLATFORM = 'cloud.platform';
export const ATTR_CLOUD_REGION = 'cloud.region';
export const ATTR_CLOUD_AVAILABILITY_ZONE = 'cloud.availability_zone';
export const ATTR_CLOUD_ACCOUNT_ID = 'cloud.account.id';
export const ATTR_CLOUD_RESOURCE_ID = 'cloud.resource_id';
export const ATTR_HOST_ID = 'host.id';
export const ATTR_HOST_TYPE = 'host.type';
export const ATTR_HOST_IMAGE_ID = 'host.image.id';
export const ATTR_HOST_NAME = 'host.name';
export const ATTR_CONTAINER_ID = 'container.id';
export const ATTR_CONTAINER_NAME = 'container.name';
export const ATTR_CONTAINER_IMAGE_ID = 'container.image.id';
export const ATTR_CONTAINER_IMAGE_NAME = 'container.image.name';
export const ATTR_CONTAINER_IMAGE_TAGS = 'container.image.tags';
export const ATTR_AWS_ECS_CLUSTER_ARN = 'aws.ecs.cluster.arn';
export const ATTR_AWS_ECS_CONTAINER_ARN = 'aws.ecs.container.arn';
export const ATTR_AWS_ECS_LAUNCHTYPE = 'aws.ecs.launchtype';
export const ATTR_AWS_ECS_SERVICE_NAME = 'aws.ecs.service.name';
export const ATTR_AWS_ECS_TASK_ARN = 'aws.ecs.task.arn';
export const ATTR_AWS_ECS_TASK_FAMILY = 'aws.ecs.task.family';
export const ATTR_AWS_ECS_TASK_ID = 'aws.ecs.task.id';
export const ATTR_AWS_ECS_TASK_REVISION = 'aws.ecs.task.revision';
export const ATTR_AWS_LOG_GROUP_NAMES = 'aws.log.group.names';
export const ATTR_AWS_LOG_GROUP_ARNS = 'aws.log.group.arns';
export const ATTR_AWS_LOG_STREAM_NAMES = 'aws.log.stream.names';
export const ATTR_AWS_LOG_STREAM_ARNS = 'aws.log.stream.arns';

/** Every attribute key detectAws can set. */
export const AWS_ATTRIBUTE_KEYS: readonly string[] = [
  ATTR_CLOUD_PROVIDER,
  ATTR_CLOUD_PLATFORM,
  ATTR_CLOUD_REGION,
  ATTR_CLOUD_AVAILABILITY_ZONE,
  ATTR_CLOUD_ACCOUNT_ID,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_HOST_ID,
  ATTR_HOST_TYPE,
  ATTR_HOST_IMAGE_ID,
  ATTR_HOST_NAME,
  ATTR_CONTAINER_ID,
  ATTR_CONTAINER_NAME,
  ATTR_CONTAINER_IMAGE_ID,
  ATTR_CONTAINER_IMAGE_NAME,
  ATTR_CONTAINER_IMAGE_TAGS,
  ATTR_AWS_ECS_CLUSTER_ARN,
  ATTR_AWS_ECS_CONTAINER_ARN,
  ATTR_AWS_ECS_LAUNCHTYPE,
  ATTR_AWS_ECS_SERVICE_NAME,
  ATTR_AWS_ECS_TASK_ARN,
  ATTR_AWS_ECS_TASK_FAMILY,
  ATTR_AWS_ECS_TASK_ID,
  ATTR_AWS_ECS_TASK_REVISION,
  ATTR_AWS_LOG_GROUP_NAMES,
  ATTR_AWS_LOG_GROUP_ARNS,
  ATTR_AWS_LOG_STREAM_NAMES,
  ATTR_AWS_LOG_STREAM_ARNS,
];

const kubernetesHostsHeader = '# Kubernetes-managed hosts file';
const dmiDirectory = '/sys/class/dmi/id';
const hypervisorUuidFile = '/sys/hypervisor/uuid';
const instanceDataFile = '/run/cloud-init/instance-data.json';
const defaultImdsEndpoint = 'http://169.254.169.254';
const nitroVendor = 'Amazon EC2';
const xenVendor = 'Xen';

/** Detects the AWS platform the process runs on and the attributes that describe it. */
export function detectAws(inputs: AwsDetectionInputs): AwsDetection {
  if (isKubernetes(inputs) || trimmed(inputs.env.AWS_LAMBDA_FUNCTION_NAME)) {
    return { attributes: {} };
  }
  const ecsUri = trimmed(inputs.env.ECS_CONTAINER_METADATA_URI_V4);
  if (ecsUri) {
    return detectEcs(inputs, ecsUri);
  }
  const dmi = readDmi(inputs.root);
  if (isEc2(inputs.root, dmi)) {
    return detectEc2(inputs, dmi);
  }
  return { attributes: {} };
}

function isKubernetes({ root, env }: AwsDetectionInputs): boolean {
  if (trimmed(env.KUBERNETES_SERVICE_HOST)) {
    return true;
  }
  const hosts = readFile(root, '/etc/hosts');
  return hosts !== undefined && hosts.startsWith(kubernetesHostsHeader);
}

interface Dmi {
  sysVendor?: string;
  biosVersion?: string;
  boardAssetTag?: string;
  productName?: string;
}

function readDmi(root: string): Dmi {
  const read = (name: string) => trimmed(readFile(root, `${dmiDirectory}/${name}`));
  return {
    sysVendor: read('sys_vendor'),
    biosVersion: read('bios_version'),
    boardAssetTag: read('board_asset_tag'),
    productName: read('product_name'),
  };
}

function isEc2(root: string, dmi: Dmi): boolean {
  if (dmi.sysVendor === nitroVendor) {
    return true;
  }
  if (dmi.sysVendor !== xenVendor) {
    return false;
  }
  if (dmi.biosVersion?.endsWith('.amazon')) {
    return true;
  }
  const hypervisorUuid = trimmed(readFile(root, hypervisorUuidFile));
  return hypervisorUuid !== undefined && hypervisorUuid.toLowerCase().startsWith('ec2');
}

/** Returns host.id and host.type from the DMI files, which only Nitro instances fill in. */
function hostFromDmi(dmi: Dmi): AwsAttributes {
  const attributes: AwsAttributes = {};
  if (dmi.sysVendor !== nitroVendor) {
    return attributes;
  }
  if (dmi.boardAssetTag?.startsWith('i-')) {
    attributes[ATTR_HOST_ID] = dmi.boardAssetTag;
  }
  if (dmi.productName) {
    attributes[ATTR_HOST_TYPE] = dmi.productName;
  }
  return attributes;
}

interface Ec2Identity {
  accountId?: string;
  region?: string;
  availabilityZone?: string;
  instanceId?: string;
  instanceType?: string;
  imageId?: string;
  partition?: string;
  hostName?: string;
}

function detectEc2(inputs: AwsDetectionInputs, dmi: Dmi): AwsDetection {
  const fromFiles = { ...definedOnly(identityFromInstanceData(inputs.root)), ...definedOnly(identityFromDmi(dmi)) };
  const attributes: AwsAttributes = {
    [ATTR_CLOUD_PROVIDER]: 'aws',
    [ATTR_CLOUD_PLATFORM]: 'aws_ec2',
    ...ec2Attributes(fromFiles),
  };
  const request: ImdsRequest = {
    identityDocument: lacksIdentityDocumentFields(fromFiles),
    hostname: !fromFiles.hostName,
    partition: !fromFiles.partition,
  };
  const needsImds = request.identityDocument || request.hostname || request.partition;
  if (!needsImds || trimmed(inputs.env.AWS_EC2_METADATA_DISABLED)?.toLowerCase() === 'true') {
    return { attributes };
  }

  const endpoint = (trimmed(inputs.env.AWS_EC2_METADATA_SERVICE_ENDPOINT) ?? defaultImdsEndpoint).replace(/\/+$/, '');
  const pending = safely(async () => {
    const imds = await inputs.metadata.imds(endpoint, request);
    return ec2Attributes({ ...definedOnly(identityFromImds(imds)), ...definedOnly(fromFiles) });
  }, ec2Attributes(fromFiles));
  return { attributes, pending };
}

function identityFromDmi(dmi: Dmi): Ec2Identity {
  const host = hostFromDmi(dmi);
  return {
    instanceId: host[ATTR_HOST_ID] as string | undefined,
    instanceType: host[ATTR_HOST_TYPE] as string | undefined,
  };
}

function identityFromInstanceData(root: string): Ec2Identity {
  const content = readFile(root, instanceDataFile);
  if (content === undefined) {
    return {};
  }
  let data: any;
  try {
    data = JSON.parse(content);
  } catch {
    return {};
  }
  const v1 = data?.v1;
  const document = data?.ds?.dynamic?.['instance-identity']?.document;
  return {
    accountId: str(document?.accountId),
    region: str(v1?.region),
    availabilityZone: str(v1?.availability_zone),
    instanceId: str(v1?.instance_id),
    instanceType: str(document?.instanceType),
    imageId: str(document?.imageId),
    partition: str(data?.ds?.['meta-data']?.services?.partition),
    hostName: str(data?.ds?.['meta-data']?.hostname),
  };
}

function identityFromImds(imds: ImdsMetadata): Ec2Identity {
  const document: any = imds?.identityDocument;
  return {
    accountId: str(document?.accountId),
    region: str(document?.region),
    availabilityZone: str(document?.availabilityZone),
    instanceId: str(document?.instanceId),
    instanceType: str(document?.instanceType),
    imageId: str(document?.imageId),
    partition: str(imds?.partition),
    hostName: str(imds?.hostname),
  };
}

/** Returns whether the files lack a field the instance identity document has. */
function lacksIdentityDocumentFields(identity: Ec2Identity): boolean {
  return (
    !identity.accountId ||
    !identity.region ||
    !identity.availabilityZone ||
    !identity.instanceId ||
    !identity.instanceType ||
    !identity.imageId
  );
}

function ec2Attributes(identity: Ec2Identity): AwsAttributes {
  const attributes: AwsAttributes = {};
  setIfDefined(attributes, ATTR_CLOUD_REGION, identity.region);
  setIfDefined(attributes, ATTR_CLOUD_AVAILABILITY_ZONE, identity.availabilityZone);
  setIfDefined(attributes, ATTR_CLOUD_ACCOUNT_ID, identity.accountId);
  setIfDefined(attributes, ATTR_HOST_ID, identity.instanceId);
  setIfDefined(attributes, ATTR_HOST_TYPE, identity.instanceType);
  setIfDefined(attributes, ATTR_HOST_IMAGE_ID, identity.imageId);
  setIfDefined(attributes, ATTR_HOST_NAME, identity.hostName);
  if (identity.partition && identity.region && identity.accountId && identity.instanceId) {
    attributes[ATTR_CLOUD_RESOURCE_ID] =
      `arn:${identity.partition}:ec2:${identity.region}:${identity.accountId}:instance/${identity.instanceId}`;
  }
  return attributes;
}

function detectEcs(inputs: AwsDetectionInputs, uri: string): AwsDetection {
  // Read the DMI files now, so the pending part only waits on the network.
  const dmi = readDmi(inputs.root);
  const pending = safely(async () => {
    const metadata = await inputs.metadata.ecsMetadata(uri.replace(/\/+$/, ''));
    return metadata ? ecsAttributes(metadata, dmi, inputs.env) : {};
  }, {});
  return {
    attributes: {
      [ATTR_CLOUD_PROVIDER]: 'aws',
      [ATTR_CLOUD_PLATFORM]: 'aws_ecs',
    },
    pending,
  };
}

interface Arn {
  partition: string;
  region: string;
  account: string;
  resource: string;
}

function parseArn(value: unknown): Arn | undefined {
  const arn = str(value);
  if (!arn) {
    return undefined;
  }
  const parts = arn.split(':');
  if (parts.length < 6 || parts[0] !== 'arn') {
    return undefined;
  }
  return { partition: parts[1], region: parts[3], account: parts[4], resource: parts.slice(5).join(':') };
}

function ecsAttributes(
  { container, task }: EcsMetadata,
  dmi: Dmi,
  env: Record<string, string | undefined>,
): AwsAttributes {
  const c: any = container;
  const t: any = task;
  const attributes: AwsAttributes = {};

  const taskArnValue = str(t?.TaskARN);
  const taskArn = parseArn(taskArnValue);
  setIfDefined(attributes, ATTR_AWS_ECS_TASK_ARN, taskArnValue);
  if (taskArn) {
    setIfDefined(attributes, ATTR_CLOUD_REGION, taskArn.region);
    setIfDefined(attributes, ATTR_CLOUD_ACCOUNT_ID, taskArn.account);
    setIfDefined(attributes, ATTR_AWS_ECS_TASK_ID, lastSegment(taskArn.resource));
  }
  setIfDefined(attributes, ATTR_CLOUD_AVAILABILITY_ZONE, str(t?.AvailabilityZone));

  const containerArn = str(c?.ContainerARN);
  setIfDefined(attributes, ATTR_CLOUD_RESOURCE_ID, containerArn);
  setIfDefined(attributes, ATTR_AWS_ECS_CONTAINER_ARN, containerArn);

  const cluster = str(t?.Cluster);
  if (cluster?.startsWith('arn:')) {
    attributes[ATTR_AWS_ECS_CLUSTER_ARN] = cluster;
  } else if (cluster && taskArn) {
    attributes[ATTR_AWS_ECS_CLUSTER_ARN] =
      `arn:${taskArn.partition}:ecs:${taskArn.region}:${taskArn.account}:cluster/${cluster}`;
  }

  const launchType = str(t?.LaunchType);
  setIfDefined(attributes, ATTR_AWS_ECS_LAUNCHTYPE, launchType?.toLowerCase());
  setIfDefined(attributes, ATTR_AWS_ECS_TASK_FAMILY, str(t?.Family));
  setIfDefined(attributes, ATTR_AWS_ECS_TASK_REVISION, str(t?.Revision));
  setIfDefined(attributes, ATTR_AWS_ECS_SERVICE_NAME, str(t?.ServiceName));

  setIfDefined(attributes, ATTR_CONTAINER_ID, str(c?.DockerId));
  setIfDefined(attributes, ATTR_CONTAINER_NAME, str(c?.DockerName));
  setIfDefined(attributes, ATTR_CONTAINER_IMAGE_ID, str(c?.ImageID));
  const image = parseImage(str(c?.Image));
  setIfDefined(attributes, ATTR_CONTAINER_IMAGE_NAME, image?.name);
  if (image?.tag) {
    attributes[ATTR_CONTAINER_IMAGE_TAGS] = [image.tag];
  }

  if (c?.LogDriver === 'awslogs') {
    Object.assign(attributes, ecsLogAttributes(c?.LogOptions, taskArn));
  }

  // On Fargate, the DMI files describe a host outside the customer's account.
  const onEc2 = launchType ? launchType === 'EC2' : env.AWS_EXECUTION_ENV === 'AWS_ECS_EC2';
  if (onEc2) {
    Object.assign(attributes, hostFromDmi(dmi));
  }
  return attributes;
}

/** Splits an image reference into its name and tag, ignoring any digest. */
function parseImage(reference: string | undefined): { name?: string; tag?: string } | undefined {
  if (!reference) {
    return undefined;
  }
  const withoutDigest = reference.split('@')[0];
  const colon = withoutDigest.lastIndexOf(':');
  if (colon > withoutDigest.lastIndexOf('/')) {
    return { name: trimmed(withoutDigest.substring(0, colon)), tag: trimmed(withoutDigest.substring(colon + 1)) };
  }
  return { name: trimmed(withoutDigest) };
}

function ecsLogAttributes(options: any, taskArn: Arn | undefined): AwsAttributes {
  const group = str(options?.['awslogs-group']);
  if (!group) {
    return {};
  }
  const stream = str(options?.['awslogs-stream']);
  const attributes: AwsAttributes = { [ATTR_AWS_LOG_GROUP_NAMES]: [group] };
  if (stream) {
    attributes[ATTR_AWS_LOG_STREAM_NAMES] = [stream];
  }
  const region = str(options?.['awslogs-region']) ?? taskArn?.region;
  if (taskArn && region) {
    const groupArn = `arn:${taskArn.partition}:logs:${region}:${taskArn.account}:log-group:${group}`;
    attributes[ATTR_AWS_LOG_GROUP_ARNS] = [groupArn];
    if (stream) {
      attributes[ATTR_AWS_LOG_STREAM_ARNS] = [`${groupArn}:log-stream:${stream}`];
    }
  }
  return attributes;
}

function readFile(root: string, absolutePath: string): string | undefined {
  try {
    return fs.readFileSync(path.join(root, absolutePath), 'utf8');
  } catch {
    return undefined;
  }
}

/** Runs the given function and resolves to the fallback if it throws or rejects. */
async function safely(run: () => Promise<AwsAttributes>, fallback: AwsAttributes): Promise<AwsAttributes> {
  try {
    return await run();
  } catch {
    return fallback;
  }
}

function setIfDefined(attributes: AwsAttributes, key: string, value: string | undefined) {
  if (value) {
    attributes[key] = value;
  }
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>;
}

function lastSegment(resource: string): string | undefined {
  const segments = resource.split('/');
  return segments.length > 1 ? segments[segments.length - 1] : undefined;
}

function str(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return String(value);
  }
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result ? result : undefined;
}
