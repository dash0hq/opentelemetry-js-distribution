// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect } from 'chai';

import { AwsMetadataClient, EcsMetadata, ImdsMetadata, ImdsRequest, detectAws } from './detection';

const account = '123456789012';
const instanceId = 'i-0123456789abcdef0';
const region = 'us-west-2';
const hostname = 'ip-192-0-2-10.us-west-2.compute.internal';

const nitroDmi = {
  '/sys/class/dmi/id/sys_vendor': 'Amazon EC2\n',
  '/sys/class/dmi/id/bios_version': '1.0\n',
  '/sys/class/dmi/id/board_asset_tag': `${instanceId}\n`,
  '/sys/class/dmi/id/product_name': 't3.micro\n',
};

const xenDmi = {
  '/sys/class/dmi/id/sys_vendor': 'Xen\n',
  '/sys/class/dmi/id/bios_version': '4.11.amazon\n',
  '/sys/class/dmi/id/product_name': 'HVM domU\n',
};

const identityDocument = {
  accountId: account,
  availabilityZone: 'us-west-2c',
  imageId: 'ami-0123456789abcdef0',
  instanceId,
  instanceType: 't3.micro',
  region,
};

const instanceData = JSON.stringify({
  v1: { region, availability_zone: 'us-west-2c', instance_id: instanceId },
  ds: {
    dynamic: { 'instance-identity': { document: identityDocument } },
    'meta-data': { hostname, services: { partition: 'aws' } },
  },
});

const expectedEc2 = {
  'cloud.provider': 'aws',
  'cloud.platform': 'aws_ec2',
  'cloud.region': region,
  'cloud.availability_zone': 'us-west-2c',
  'cloud.account.id': account,
  'cloud.resource_id': `arn:aws:ec2:${region}:${account}:instance/${instanceId}`,
  'host.id': instanceId,
  'host.type': 't3.micro',
  'host.image.id': 'ami-0123456789abcdef0',
  'host.name': hostname,
};

const imdsAnswers: ImdsMetadata = { identityDocument, hostname, partition: 'aws' };

const taskArn = `arn:aws:ecs:${region}:${account}:task/my-cluster/0123456789abcdef0123456789abcdef`;
const containerArn = `arn:aws:ecs:${region}:${account}:container/my-cluster/0123456789abcdef0123456789abcdef/1a2b3c4d`;

function ecsMetadata(task: object = {}, container: object = {}): EcsMetadata {
  return {
    container: { ContainerARN: containerArn, ...container },
    task: {
      Cluster: `arn:aws:ecs:${region}:${account}:cluster/my-cluster`,
      TaskARN: taskArn,
      Family: 'my-family',
      Revision: '3',
      AvailabilityZone: 'us-west-2a',
      LaunchType: 'FARGATE',
      ...task,
    },
  };
}

class FakeMetadataClient implements AwsMetadataClient {
  calls: string[] = [];

  constructor(private readonly responses: { ecs?: EcsMetadata; imds?: ImdsMetadata } = {}) {}

  async ecsMetadata(uri: string) {
    this.calls.push(`ecs ${uri}`);
    return this.responses.ecs;
  }

  async imds(endpoint: string, request: ImdsRequest) {
    const asked = Object.entries(request).filter(([, wanted]) => wanted);
    this.calls.push(`imds ${endpoint} ${asked.map(([name]) => name).join(',')}`);
    return this.responses.imds ?? {};
  }
}

describe('AWS detection', () => {
  const roots: string[] = [];

  function fakeRoot(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dash0-aws-'));
    roots.push(root);
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    return root;
  }

  async function detect(
    files: Record<string, string>,
    env: Record<string, string> = {},
    client = new FakeMetadataClient(),
  ) {
    const detection = detectAws({ root: fakeRoot(files), env, metadata: client });
    const pending = detection.pending ? await detection.pending : {};
    return { sync: detection.attributes, all: { ...pending, ...detection.attributes }, detection, client };
  }

  afterEach(() => {
    roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
  });

  describe('off AWS', () => {
    it('adds nothing and makes no call', async () => {
      const { all, detection, client } = await detect({ '/etc/hosts': '127.0.0.1 localhost\n' });
      expect(all).to.deep.equal({});
      expect(detection.pending).to.not.exist;
      expect(client.calls).to.be.empty;
    });

    it('adds nothing for a Xen host that is not on AWS', async () => {
      const { all, client } = await detect({ ...xenDmi, '/sys/class/dmi/id/bios_version': '4.2\n' });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });
  });

  describe('Lambda', () => {
    it('adds nothing and makes no call, even on EC2 hardware', async () => {
      const { all, detection, client } = await detect(
        { ...nitroDmi, '/run/cloud-init/instance-data.json': instanceData },
        { AWS_LAMBDA_FUNCTION_NAME: 'my-function', ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/abc' },
      );
      expect(all).to.deep.equal({});
      expect(detection.pending).to.not.exist;
      expect(client.calls).to.be.empty;
    });
  });

  describe('Kubernetes', () => {
    it('adds nothing when /etc/hosts is managed by the kubelet, even on EC2 hardware', async () => {
      const { all, client } = await detect({
        ...nitroDmi,
        '/etc/hosts': '# Kubernetes-managed hosts file.\n127.0.0.1 localhost\n',
      });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });

    it('adds nothing for a host-network pod', async () => {
      const { all } = await detect({ ...nitroDmi, '/etc/hosts': '# Kubernetes-managed hosts file (host network).\n' });
      expect(all).to.deep.equal({});
    });

    it('adds nothing when KUBERNETES_SERVICE_HOST is set', async () => {
      const { all, client } = await detect(nitroDmi, {
        KUBERNETES_SERVICE_HOST: '10.0.0.1',
        ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/abc',
      });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });
  });

  describe('EC2', () => {
    it('reads everything from the files on a Nitro host, without calling IMDS', async () => {
      const { sync, detection, client } = await detect({
        ...nitroDmi,
        '/run/cloud-init/instance-data.json': instanceData,
      });
      expect(sync).to.deep.equal(expectedEc2);
      expect(detection.pending).to.not.exist;
      expect(client.calls).to.be.empty;
    });

    it('reads everything from the files on a Xen host', async () => {
      const { sync, client } = await detect({ ...xenDmi, '/run/cloud-init/instance-data.json': instanceData });
      expect(sync).to.deep.equal(expectedEc2);
      expect(client.calls).to.be.empty;
    });

    it('recognizes Xen by the hypervisor UUID', async () => {
      const { sync } = await detect({
        ...xenDmi,
        '/sys/class/dmi/id/bios_version': '4.2\n',
        '/sys/hypervisor/uuid': 'ec2a1b2c-0000-0000-0000-000000000000\n',
        '/run/cloud-init/instance-data.json': instanceData,
      });
      expect(sync).to.deep.equal(expectedEc2);
    });

    it('uses DMI for host.id and host.type in a container, and fills the rest from IMDS', async () => {
      const client = new FakeMetadataClient({ imds: imdsAnswers });
      const { sync, all } = await detect(nitroDmi, {}, client);
      expect(sync).to.deep.equal({
        'cloud.provider': 'aws',
        'cloud.platform': 'aws_ec2',
        'host.id': instanceId,
        'host.type': 't3.micro',
      });
      expect(all).to.deep.equal(expectedEc2);
      expect(client.calls).to.deep.equal(['imds http://169.254.169.254 identityDocument,hostname,partition']);
    });

    it('asks IMDS only for the hostname when instance-data.json lacks it', async () => {
      const withoutHostname = JSON.parse(instanceData);
      delete withoutHostname.ds['meta-data'].hostname;
      const client = new FakeMetadataClient({ imds: { hostname } });
      const { sync, all } = await detect(
        { ...nitroDmi, '/run/cloud-init/instance-data.json': JSON.stringify(withoutHostname) },
        {},
        client,
      );
      expect(sync).to.not.have.property('host.name');
      expect(all).to.deep.equal(expectedEc2);
      expect(client.calls).to.deep.equal(['imds http://169.254.169.254 hostname']);
    });

    it('asks IMDS only for the identity document when instance-data.json lacks one of its fields', async () => {
      const withoutImage = JSON.parse(instanceData);
      delete withoutImage.ds.dynamic['instance-identity'].document.imageId;
      const client = new FakeMetadataClient({ imds: { identityDocument } });
      const { all } = await detect(
        { ...nitroDmi, '/run/cloud-init/instance-data.json': JSON.stringify(withoutImage) },
        {},
        client,
      );
      expect(client.calls).to.deep.equal(['imds http://169.254.169.254 identityDocument']);
      expect(all).to.deep.equal(expectedEc2);
    });

    it('asks IMDS only for the partition when instance-data.json lacks it', async () => {
      const withoutPartition = JSON.parse(instanceData);
      delete withoutPartition.ds['meta-data'].services;
      const client = new FakeMetadataClient({ imds: { partition: 'aws-cn' } });
      const { all } = await detect(
        { ...nitroDmi, '/run/cloud-init/instance-data.json': JSON.stringify(withoutPartition) },
        {},
        client,
      );
      expect(client.calls).to.deep.equal(['imds http://169.254.169.254 partition']);
      expect(all).to.have.property('cloud.resource_id', `arn:aws-cn:ec2:${region}:${account}:instance/${instanceId}`);
    });

    it('does not call IMDS when AWS_EC2_METADATA_DISABLED is true, in any case', async () => {
      const client = new FakeMetadataClient({ imds: imdsAnswers });
      const { all, detection } = await detect(nitroDmi, { AWS_EC2_METADATA_DISABLED: 'TRUE' }, client);
      expect(all).to.deep.equal({
        'cloud.provider': 'aws',
        'cloud.platform': 'aws_ec2',
        'host.id': instanceId,
        'host.type': 't3.micro',
      });
      expect(detection.pending).to.not.exist;
      expect(client.calls).to.be.empty;
    });

    it('calls IMDS when AWS_EC2_METADATA_DISABLED has another value', async () => {
      const client = new FakeMetadataClient({ imds: imdsAnswers });
      const { all } = await detect(nitroDmi, { AWS_EC2_METADATA_DISABLED: 'false' }, client);
      expect(all).to.deep.equal(expectedEc2);
    });

    it('uses AWS_EC2_METADATA_SERVICE_ENDPOINT for IMDS', async () => {
      const client = new FakeMetadataClient();
      await detect(nitroDmi, { AWS_EC2_METADATA_SERVICE_ENDPOINT: 'http://localhost:1338/' }, client);
      expect(client.calls).to.deep.equal(['imds http://localhost:1338 identityDocument,hostname,partition']);
    });

    it('keeps the file attributes when IMDS does not answer', async () => {
      const { all } = await detect(nitroDmi);
      expect(all).to.deep.equal({
        'cloud.provider': 'aws',
        'cloud.platform': 'aws_ec2',
        'host.id': instanceId,
        'host.type': 't3.micro',
      });
    });

    it('keeps what IMDS returned when the identity document call fails', async () => {
      const client = new FakeMetadataClient({ imds: { hostname, partition: 'aws' } });
      const { all } = await detect(nitroDmi, {}, client);
      expect(all).to.deep.equal({
        'cloud.provider': 'aws',
        'cloud.platform': 'aws_ec2',
        'host.id': instanceId,
        'host.type': 't3.micro',
        'host.name': hostname,
      });
    });

    it('omits cloud.resource_id without a partition', async () => {
      const client = new FakeMetadataClient({ imds: { identityDocument } });
      const { all } = await detect(nitroDmi, {}, client);
      expect(all).to.not.have.property('cloud.resource_id');
      expect(all).to.have.property('cloud.account.id', account);
    });

    it('prefers the files over IMDS', async () => {
      const client = new FakeMetadataClient({
        imds: { ...imdsAnswers, identityDocument: { ...identityDocument, instanceType: 'from-imds' } },
      });
      const { all } = await detect(nitroDmi, {}, client);
      expect(all).to.have.property('host.type', 't3.micro');
    });

    it('prefers DMI over instance-data.json for host.id and host.type', async () => {
      const { sync } = await detect({
        ...nitroDmi,
        '/sys/class/dmi/id/product_name': 't3.small\n',
        '/run/cloud-init/instance-data.json': instanceData,
      });
      expect(sync).to.include({ 'host.id': instanceId, 'host.type': 't3.small' });
    });

    it('adds only the gate attributes in a container on Xen when IMDS does not answer', async () => {
      const { all } = await detect(xenDmi);
      expect(all).to.deep.equal({ 'cloud.provider': 'aws', 'cloud.platform': 'aws_ec2' });
    });
  });

  describe('ECS', () => {
    const ecsEnv = { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/abc-123' };

    it('sets the provider and platform synchronously and makes one round of metadata calls', async () => {
      const client = new FakeMetadataClient({ ecs: ecsMetadata() });
      const { sync, client: used } = await detect(nitroDmi, ecsEnv, client);
      expect(sync).to.deep.equal({ 'cloud.provider': 'aws', 'cloud.platform': 'aws_ecs' });
      expect(used.calls).to.deep.equal(['ecs http://169.254.170.2/v4/abc-123']);
    });

    it('reports a Fargate task without host attributes', async () => {
      const { all } = await detect(nitroDmi, ecsEnv, new FakeMetadataClient({ ecs: ecsMetadata() }));
      expect(all).to.deep.equal({
        'cloud.provider': 'aws',
        'cloud.platform': 'aws_ecs',
        'cloud.region': region,
        'cloud.account.id': account,
        'cloud.availability_zone': 'us-west-2a',
        'cloud.resource_id': containerArn,
        'aws.ecs.cluster.arn': `arn:aws:ecs:${region}:${account}:cluster/my-cluster`,
        'aws.ecs.container.arn': containerArn,
        'aws.ecs.launchtype': 'fargate',
        'aws.ecs.task.arn': taskArn,
        'aws.ecs.task.family': 'my-family',
        'aws.ecs.task.id': '0123456789abcdef0123456789abcdef',
        'aws.ecs.task.revision': '3',
      });
    });

    it('reports the host of a task on ECS on EC2, and builds the cluster ARN from a short name', async () => {
      const client = new FakeMetadataClient({ ecs: ecsMetadata({ LaunchType: 'EC2', Cluster: 'my-cluster' }) });
      const { all } = await detect(nitroDmi, ecsEnv, client);
      expect(all).to.include({
        'aws.ecs.launchtype': 'ec2',
        'aws.ecs.cluster.arn': `arn:aws:ecs:${region}:${account}:cluster/my-cluster`,
        'host.id': instanceId,
        'host.type': 't3.micro',
      });
    });

    it('reports the host on ECS on EC2 from AWS_EXECUTION_ENV when LaunchType is missing', async () => {
      const client = new FakeMetadataClient({ ecs: ecsMetadata({ LaunchType: undefined }) });
      const { all } = await detect(nitroDmi, { ...ecsEnv, AWS_EXECUTION_ENV: 'AWS_ECS_EC2' }, client);
      expect(all).to.include({ 'host.id': instanceId, 'host.type': 't3.micro' });
      expect(all).to.not.have.property('aws.ecs.launchtype');
    });

    it('sets aws.ecs.service.name from ServiceName only', async () => {
      const withService = await detect(
        {},
        ecsEnv,
        new FakeMetadataClient({ ecs: ecsMetadata({ ServiceName: 'my-service', Group: 'service:my-service' }) }),
      );
      expect(withService.all).to.have.property('aws.ecs.service.name', 'my-service');

      const standalone = await detect(
        {},
        ecsEnv,
        new FakeMetadataClient({ ecs: ecsMetadata({ Group: 'family:my-family' }) }),
      );
      expect(standalone.all).to.not.have.property('aws.ecs.service.name');
    });

    it('reports the container and its image', async () => {
      const client = new FakeMetadataClient({
        ecs: ecsMetadata(
          {},
          {
            DockerId: '0123456789abcdef0123456789abcdef-1234567890',
            DockerName: 'app',
            Image: 'public.ecr.aws/amazonlinux/amazonlinux:2023',
            ImageID: 'sha256:0123456789abcdef',
          },
        ),
      });
      const { all } = await detect({}, ecsEnv, client);
      expect(all).to.deep.include({
        'container.id': '0123456789abcdef0123456789abcdef-1234567890',
        'container.name': 'app',
        'container.image.id': 'sha256:0123456789abcdef',
        'container.image.name': 'public.ecr.aws/amazonlinux/amazonlinux',
        'container.image.tags': ['2023'],
      });
    });

    for (const [image, name, tags] of [
      ['registry.example.com:5000/app', 'registry.example.com:5000/app', undefined],
      ['registry.example.com:5000/app:1.2', 'registry.example.com:5000/app', ['1.2']],
      ['app@sha256:0123', 'app', undefined],
      ['app:1.2@sha256:0123', 'app', ['1.2']],
    ] as const) {
      it(`splits the image reference ${image}`, async () => {
        const client = new FakeMetadataClient({ ecs: ecsMetadata({}, { Image: image }) });
        const { all } = await detect({}, ecsEnv, client);
        expect(all).to.have.property('container.image.name', name);
        expect(all['container.image.tags']).to.deep.equal(tags);
      });
    }

    it('reports the awslogs group and stream', async () => {
      const client = new FakeMetadataClient({
        ecs: ecsMetadata(
          {},
          { LogDriver: 'awslogs', LogOptions: { 'awslogs-group': '/my-group', 'awslogs-stream': 'app/abc' } },
        ),
      });
      const { all } = await detect({}, ecsEnv, client);
      const groupArn = `arn:aws:logs:${region}:${account}:log-group:/my-group`;
      expect(all).to.deep.include({
        'aws.log.group.names': ['/my-group'],
        'aws.log.group.arns': [groupArn],
        'aws.log.stream.names': ['app/abc'],
        'aws.log.stream.arns': [`${groupArn}:log-stream:app/abc`],
      });
    });

    it('uses awslogs-region for the log ARNs', async () => {
      const client = new FakeMetadataClient({
        ecs: ecsMetadata(
          {},
          { LogDriver: 'awslogs', LogOptions: { 'awslogs-group': '/my-group', 'awslogs-region': 'eu-central-1' } },
        ),
      });
      const { all } = await detect({}, ecsEnv, client);
      expect(all).to.deep.include({
        'aws.log.group.arns': [`arn:aws:logs:eu-central-1:${account}:log-group:/my-group`],
      });
      expect(all).to.not.have.property('aws.log.stream.names');
    });

    it('reports no logs for another log driver', async () => {
      const client = new FakeMetadataClient({
        ecs: ecsMetadata({}, { LogDriver: 'json-file', LogOptions: { 'awslogs-group': '/my-group' } }),
      });
      const { all } = await detect({}, ecsEnv, client);
      expect(Object.keys(all).filter(key => key.startsWith('aws.log.'))).to.be.empty;
    });

    it('keeps the provider and platform when the metadata call fails', async () => {
      const { all } = await detect(nitroDmi, ecsEnv);
      expect(all).to.deep.equal({ 'cloud.provider': 'aws', 'cloud.platform': 'aws_ecs' });
    });

    it('never reports EC2 when the ECS gate matches', async () => {
      const { all, client } = await detect(
        { ...nitroDmi, '/run/cloud-init/instance-data.json': instanceData },
        ecsEnv,
        new FakeMetadataClient({ ecs: ecsMetadata() }),
      );
      expect(all).to.have.property('cloud.platform', 'aws_ecs');
      expect(all).to.not.have.property('host.id');
      expect(client.calls.some(call => call.startsWith('imds'))).to.be.false;
    });
  });
});
