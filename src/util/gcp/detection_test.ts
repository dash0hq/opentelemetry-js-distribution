// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect } from 'chai';

import { GcpMetadataClient, detectGcp, gcpPlatform } from './detection';
import { AwsMetadataClient, detectAws } from '../aws/detection';

const project = 'my-project';
const zone = 'us-central1-a';

const googleDmi = {
  '/sys/class/dmi/id/sys_vendor': 'Google\n',
  '/sys/class/dmi/id/product_name': 'Google Compute Engine\n',
};

const kubernetesHosts = {
  '/etc/hosts': '# Kubernetes-managed hosts file.\n127.0.0.1\tlocalhost\n',
};

const computeEngineMetadata = {
  'project/project-id': project,
  'instance/id': '1234567890123456789',
  'instance/zone': `projects/123456789012/zones/${zone}`,
  'instance/name': 'my-vm',
  'instance/hostname': `my-vm.${zone}.c.${project}.internal`,
  'instance/machine-type': 'projects/123456789012/machineTypes/e2-small',
  'instance/image': 'projects/debian-cloud/global/images/debian-12-bookworm-v20261208',
};

const expectedComputeEngine = {
  'cloud.provider': 'gcp',
  'cloud.platform': 'gcp_compute_engine',
  'cloud.account.id': project,
  'cloud.availability_zone': zone,
  'cloud.region': 'us-central1',
  'cloud.resource_id': `//compute.googleapis.com/projects/${project}/zones/${zone}/instances/my-vm`,
  'host.id': '1234567890123456789',
  'host.name': 'my-vm',
  'host.type': 'e2-small',
  'host.image.name': 'debian-12-bookworm-v20261208',
  'gcp.gce.instance.name': 'my-vm',
  'gcp.gce.instance.hostname': `my-vm.${zone}.c.${project}.internal`,
};

const cloudRunMetadata = {
  'project/project-id': project,
  'instance/id': '0087244a80f4e1b8c7d2',
  'instance/region': 'projects/123456789012/regions/us-central1',
  // Cloud Run serves a zone that is not a real zone; it must not show up.
  'instance/zone': 'projects/123456789012/zones/us-central1-1',
  'instance/name': 'must-not-be-used',
};

const serviceEnv = { K_SERVICE: 'my-service', K_REVISION: 'my-service-00001-abc', K_CONFIGURATION: 'my-service' };

const expectedService = {
  'cloud.provider': 'gcp',
  'cloud.platform': 'gcp_cloud_run',
  'cloud.account.id': project,
  'cloud.region': 'us-central1',
  'cloud.resource_id': `//run.googleapis.com/projects/${project}/locations/us-central1/services/my-service`,
  'faas.name': 'my-service',
  'faas.version': 'my-service-00001-abc',
  'faas.instance': '0087244a80f4e1b8c7d2',
};

const jobEnv = {
  CLOUD_RUN_JOB: 'my-job',
  CLOUD_RUN_EXECUTION: 'my-job-abcde',
  CLOUD_RUN_TASK_INDEX: '3',
  CLOUD_RUN_TASK_ATTEMPT: '0',
  CLOUD_RUN_TASK_COUNT: '5',
};

class FakeMetadataClient implements GcpMetadataClient {
  calls: { baseUrl: string; paths: readonly string[] }[] = [];

  constructor(
    private readonly answers: Record<string, string> = {},
    private readonly fails = false,
  ) {}

  async get(baseUrl: string, paths: readonly string[]) {
    this.calls.push({ baseUrl, paths });
    if (this.fails) {
      throw new Error('metadata server unreachable');
    }
    return Object.fromEntries(paths.filter(p => p in this.answers).map(p => [p, this.answers[p]]));
  }
}

describe('GCP detection', () => {
  const roots: string[] = [];

  function fakeRoot(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dash0-gcp-'));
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
    const detection = detectGcp({ root: fakeRoot(files), env, metadata: client });
    const pending = detection.pending ? await detection.pending : {};
    return { sync: detection.attributes, all: { ...pending, ...detection.attributes }, detection, client };
  }

  after(() => {
    for (const root of roots) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  describe('off GCP', () => {
    it('adds nothing and makes no call without DMI files', async () => {
      const { all, detection, client } = await detect({});
      expect(all).to.deep.equal({});
      expect(detection.pending).to.be.undefined;
      expect(client.calls).to.be.empty;
    });

    it('adds nothing on EC2', async () => {
      const { all, client } = await detect({
        '/sys/class/dmi/id/sys_vendor': 'Amazon EC2\n',
        '/sys/class/dmi/id/product_name': 't3.micro\n',
      });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });

    it('adds nothing for K_SERVICE without K_CONFIGURATION', async () => {
      const { all, client } = await detect({}, { K_SERVICE: 'my-service', K_REVISION: 'r1' });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });
  });

  describe('Kubernetes', () => {
    it('adds nothing when /etc/hosts is managed by the kubelet, even on Compute Engine hardware', async () => {
      const { all, client } = await detect({ ...googleDmi, ...kubernetesHosts });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });

    it('adds nothing for a host-network pod', async () => {
      const { all } = await detect({ ...googleDmi, '/etc/hosts': '# Kubernetes-managed hosts file (host network).\n' });
      expect(all).to.deep.equal({});
    });

    it('adds nothing when KUBERNETES_SERVICE_HOST is set, even with Cloud Run variables', async () => {
      const { all, client } = await detect(googleDmi, { ...serviceEnv, KUBERNETES_SERVICE_HOST: '10.0.0.1' });
      expect(all).to.deep.equal({});
      expect(client.calls).to.be.empty;
    });
  });

  describe('out-of-scope platforms', () => {
    for (const [platform, env] of [
      ['Cloud Functions (1st gen)', { FUNCTION_TARGET: 'handler', FUNCTION_NAME: 'my-function' }],
      ['App Engine', { GAE_SERVICE: 'default', GAE_VERSION: 'v1', GAE_INSTANCE: 'abc' }],
      ['a Cloud Run worker pool', { CLOUD_RUN_WORKER_POOL: 'my-pool' }],
      ['a Cloud Run instance', { CLOUD_RUN_INSTANCE: 'my-instance' }],
      ['App Engine with K_SERVICE', { GAE_SERVICE: 'default', ...serviceEnv }],
      ['a worker pool with CLOUD_RUN_JOB', { CLOUD_RUN_WORKER_POOL: 'my-pool', ...jobEnv }],
      ['an instance with K_SERVICE', { CLOUD_RUN_INSTANCE: 'my-instance', ...serviceEnv }],
    ] as const) {
      it(`adds nothing and makes no call on ${platform}, even on Compute Engine hardware`, async () => {
        const { all, client } = await detect(googleDmi, env);
        expect(all).to.deep.equal({});
        expect(client.calls).to.be.empty;
      });
    }

    it('reports them as out of scope', () => {
      expect(gcpPlatform({ root: fakeRoot({}), env: { GAE_SERVICE: 'default' } })).to.equal('out_of_scope');
      expect(gcpPlatform({ root: fakeRoot(kubernetesHosts), env: { GAE_SERVICE: 'default' } })).to.equal('kubernetes');
    });
  });

  describe('Cloud Run service', () => {
    it('sets the attributes from the environment synchronously and the rest from the metadata server', async () => {
      const client = new FakeMetadataClient(cloudRunMetadata);
      const { sync, all } = await detect({}, serviceEnv, client);
      expect(sync).to.deep.equal({
        'cloud.provider': 'gcp',
        'cloud.platform': 'gcp_cloud_run',
        'faas.name': 'my-service',
        'faas.version': 'my-service-00001-abc',
      });
      expect(all).to.deep.equal(expectedService);
      expect(client.calls).to.have.length(1);
      expect(client.calls[0].paths).to.have.members(['project/project-id', 'instance/id', 'instance/region']);
    });

    it('never reports Compute Engine, a zone or host attributes, though the DMI files say Compute Engine', async () => {
      const { all } = await detect(googleDmi, serviceEnv, new FakeMetadataClient(cloudRunMetadata));
      expect(all).to.deep.equal(expectedService);
    });

    it('reports a Cloud Run function as a service', async () => {
      const env = {
        ...serviceEnv,
        FUNCTION_TARGET: 'handler',
        FUNCTION_SIGNATURE_TYPE: 'http',
        GAE_RUNTIME: 'nodejs22',
      };
      const { all } = await detect({}, env, new FakeMetadataClient(cloudRunMetadata));
      expect(all).to.deep.equal(expectedService);
    });

    it('omits faas.version without K_REVISION', async () => {
      const { all } = await detect(
        {},
        { K_SERVICE: 'my-service', K_CONFIGURATION: 'my-service' },
        new FakeMetadataClient(cloudRunMetadata),
      );
      expect(all).to.not.have.property('faas.version');
      expect(all).to.have.property('faas.name', 'my-service');
    });

    it('keeps the attributes from the environment when the metadata server does not answer', async () => {
      const { all } = await detect({}, serviceEnv, new FakeMetadataClient({}, true));
      expect(all).to.deep.equal({
        'cloud.provider': 'gcp',
        'cloud.platform': 'gcp_cloud_run',
        'faas.name': 'my-service',
        'faas.version': 'my-service-00001-abc',
      });
    });

    it('keeps what answered, and omits cloud.resource_id without the project ID', async () => {
      const { all } = await detect(
        {},
        serviceEnv,
        new FakeMetadataClient({ 'instance/region': cloudRunMetadata['instance/region'] }),
      );
      expect(all).to.have.property('cloud.region', 'us-central1');
      expect(all).to.not.have.property('cloud.account.id');
      expect(all).to.not.have.property('cloud.resource_id');
    });
  });

  describe('Cloud Run job', () => {
    it('reports the job, its execution and task index', async () => {
      const client = new FakeMetadataClient(cloudRunMetadata);
      const { sync, all } = await detect(googleDmi, jobEnv, client);
      expect(sync).to.deep.equal({
        'cloud.provider': 'gcp',
        'cloud.platform': 'gcp_cloud_run',
        'faas.name': 'my-job',
        'gcp.cloud_run.job.execution': 'my-job-abcde',
        'gcp.cloud_run.job.task_index': 3,
      });
      expect(all).to.deep.equal({
        ...sync,
        'cloud.account.id': project,
        'cloud.region': 'us-central1',
        'cloud.resource_id': `//run.googleapis.com/projects/${project}/locations/us-central1/jobs/my-job`,
        'faas.instance': '0087244a80f4e1b8c7d2',
      });
    });

    it('omits a task index that is not a decimal integer', async () => {
      for (const index of ['', 'x', '1.5', '0x1', '99999999999999999999']) {
        const { sync } = await detect({}, { ...jobEnv, CLOUD_RUN_TASK_INDEX: index });
        expect(sync, index).to.not.have.property('gcp.cloud_run.job.task_index');
      }
    });

    it('takes precedence over the service variables', async () => {
      const { sync } = await detect({}, { ...serviceEnv, ...jobEnv });
      expect(sync).to.have.property('faas.name', 'my-job');
      expect(sync).to.not.have.property('faas.version');
    });
  });

  describe('Compute Engine', () => {
    it('sets the provider and platform synchronously and the rest from the metadata server', async () => {
      const client = new FakeMetadataClient(computeEngineMetadata);
      const { sync, all } = await detect(googleDmi, {}, client);
      expect(sync).to.deep.equal({ 'cloud.provider': 'gcp', 'cloud.platform': 'gcp_compute_engine' });
      expect(all).to.deep.equal(expectedComputeEngine);
      expect(client.calls).to.have.length(1);
      expect(client.calls[0].baseUrl).to.equal('http://169.254.169.254');
      expect(client.calls[0].paths).to.not.include('instance/region');
    });

    it('recognizes Compute Engine by the DMI product name only', async () => {
      const { sync } = await detect({ '/sys/class/dmi/id/product_name': 'Google Compute Engine\n' });
      expect(sync).to.have.property('cloud.platform', 'gcp_compute_engine');
      const other = await detect({ '/sys/class/dmi/id/sys_vendor': 'Google\n' });
      expect(other.all).to.deep.equal({});
    });

    it('reports a zonal managed instance group', async () => {
      const { all } = await detect(
        googleDmi,
        {},
        new FakeMetadataClient({
          ...computeEngineMetadata,
          'instance/attributes/created-by': `projects/123456789012/zones/${zone}/instanceGroupManagers/my-mig`,
        }),
      );
      expect(all).to.include({
        'gcp.gce.instance_group_manager.name': 'my-mig',
        'gcp.gce.instance_group_manager.zone': zone,
      });
      expect(all).to.not.have.property('gcp.gce.instance_group_manager.region');
    });

    it('reports a regional managed instance group', async () => {
      const { all } = await detect(
        googleDmi,
        {},
        new FakeMetadataClient({
          ...computeEngineMetadata,
          'instance/attributes/created-by': 'projects/123456789012/regions/us-central1/instanceGroupManagers/my-mig',
        }),
      );
      expect(all).to.include({
        'gcp.gce.instance_group_manager.name': 'my-mig',
        'gcp.gce.instance_group_manager.region': 'us-central1',
      });
    });

    it('ignores a created-by value that is not a managed instance group', async () => {
      const { all } = await detect(
        googleDmi,
        {},
        new FakeMetadataClient({
          ...computeEngineMetadata,
          'instance/attributes/created-by': 'projects/123456789012/zones/us-central1-a/instanceGroups/unmanaged',
        }),
      );
      expect(all).to.deep.equal(expectedComputeEngine);
    });

    it('keeps the provider and platform when the metadata server does not answer', async () => {
      const { all } = await detect(googleDmi, {}, new FakeMetadataClient({}, true));
      expect(all).to.deep.equal({ 'cloud.provider': 'gcp', 'cloud.platform': 'gcp_compute_engine' });
    });

    it('keeps what answered, and omits cloud.resource_id without the instance name', async () => {
      const answers: Record<string, string> = { ...computeEngineMetadata };
      delete answers['instance/name'];
      const { all } = await detect(googleDmi, {}, new FakeMetadataClient(answers));
      expect(all).to.include({ 'cloud.account.id': project, 'cloud.availability_zone': zone, 'host.type': 'e2-small' });
      expect(all).to.not.have.property('cloud.resource_id');
      expect(all).to.not.have.property('host.name');
    });

    it('uses GCE_METADATA_HOST for the metadata server', async () => {
      const client = new FakeMetadataClient(computeEngineMetadata);
      await detect(googleDmi, { GCE_METADATA_HOST: 'localhost:8080' }, client);
      expect(client.calls[0].baseUrl).to.equal('http://localhost:8080');
    });
  });

  describe('alongside dash0_aws', () => {
    const awsClient = (): AwsMetadataClient & { calls: number } => {
      const client = {
        calls: 0,
        async ecsMetadata() {
          client.calls++;
          return undefined;
        },
        async imds() {
          client.calls++;
          return {};
        },
      };
      return client;
    };

    it('leaves EC2 to dash0_aws', async () => {
      const root = fakeRoot({
        '/sys/class/dmi/id/sys_vendor': 'Amazon EC2\n',
        '/sys/class/dmi/id/board_asset_tag': 'i-0123456789abcdef0\n',
        '/sys/class/dmi/id/product_name': 't3.micro\n',
      });
      const gcpClient = new FakeMetadataClient(computeEngineMetadata);
      expect(detectGcp({ root, env: {}, metadata: gcpClient })).to.deep.equal({ attributes: {} });
      expect(gcpClient.calls).to.be.empty;
      expect(detectAws({ root, env: {}, metadata: awsClient() }).attributes).to.have.property('cloud.provider', 'aws');
    });

    for (const [platform, files, env] of [
      ['Compute Engine', googleDmi, {}],
      ['a Cloud Run service', googleDmi, serviceEnv],
      ['a Cloud Run job', googleDmi, jobEnv],
    ] as const) {
      it(`leaves ${platform} to dash0_gcp`, () => {
        const root = fakeRoot(files);
        const client = awsClient();
        const aws = detectAws({ root, env, metadata: client });
        expect(aws).to.deep.equal({ attributes: {} });
        expect(client.calls).to.equal(0);
        expect(detectGcp({ root, env, metadata: new FakeMetadataClient() }).attributes).to.have.property(
          'cloud.provider',
          'gcp',
        );
      });
    }

    it('adds nothing from either on Kubernetes', () => {
      const root = fakeRoot({ ...googleDmi, ...kubernetesHosts });
      const gcpClient = new FakeMetadataClient(computeEngineMetadata);
      const client = awsClient();
      expect(detectGcp({ root, env: {}, metadata: gcpClient })).to.deep.equal({ attributes: {} });
      expect(detectAws({ root, env: {}, metadata: client })).to.deep.equal({ attributes: {} });
      expect(gcpClient.calls).to.be.empty;
      expect(client.calls).to.equal(0);
    });

    it('leaves Lambda alone', () => {
      const env = { AWS_LAMBDA_FUNCTION_NAME: 'my-function' };
      const gcpClient = new FakeMetadataClient();
      expect(detectGcp({ root: fakeRoot({}), env, metadata: gcpClient })).to.deep.equal({ attributes: {} });
      expect(gcpClient.calls).to.be.empty;
    });
  });
});
