// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import path from 'node:path';

import { Resource, ResourceDetector } from '@opentelemetry/resources';
import { expect } from 'chai';

import {
  CreateResourceFromConfig,
  installDeclarativeResourceDetectors,
  wrapCreateResourceFromConfig,
} from './declarativeResourceDetectors';

// The module installDeclarativeResourceDetectors patches, located the same way. The specifier has no extension on
// purpose: it only resolves create-from-config.js, so a .cjs-only sdk-node build fails this test at load time. That
// build might bind createResourceFromConfig locally in startNodeSDK, which the patch cannot reach, so it needs a
// fresh look rather than a .cjs extension added here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const createFromConfigModule = require(
  path.join(path.dirname(require.resolve('@opentelemetry/sdk-node')), 'create-from-config'),
);

const detectors: Record<string, ResourceDetector> = {
  dash0_distribution: { detect: () => ({ attributes: { 'telemetry.distro.name': 'dash0-nodejs' } }) },
  dash0_kubernetes: { detect: () => ({ attributes: { 'k8s.pod.uid': 'pod-uid', 'shared.key': 'from-dash0' } }) },
  dash0_service_name: {
    detect: () => ({ attributes: { 'service.name': 'from-package-json', 'service.version': '1.2.3' } }),
  },
};

function resourceConfig(detectorNames: string[], attributes: { name: string; value: string }[] = []) {
  return {
    attributes,
    'detection/development': { detectors: detectorNames.map(name => ({ [name]: {} })) },
  };
}

describe('declarative resource detectors', () => {
  let original: CreateResourceFromConfig;
  let wrapped: CreateResourceFromConfig;

  beforeEach(() => {
    original = createFromConfigModule.createResourceFromConfig;
    wrapped = wrapCreateResourceFromConfig(original, detectors);
  });

  it('is rejected by upstream without the wrapper', () => {
    expect(() => original(resourceConfig(['dash0_kubernetes']))).to.throw();
  });

  it('passes a configuration without Dash0 detectors through unchanged', () => {
    const config = resourceConfig(['process'], [{ name: 'service.name', value: 'my-service' }]);
    const attributes = wrapped(config).attributes;
    expect(attributes).to.have.property('service.name', 'my-service');
    expect(attributes).to.have.property('process.pid', process.pid);
    expect(attributes).to.not.have.property('telemetry.distro.name');
  });

  it('passes a configuration without a detection section through unchanged', () => {
    const attributes = wrapped({ attributes: [{ name: 'service.name', value: 'my-service' }] }).attributes;
    expect(attributes).to.have.property('service.name', 'my-service');
  });

  it('applies the Dash0 detectors alongside upstream detectors', () => {
    const attributes = wrapped(resourceConfig(['process', 'dash0_distribution', 'dash0_kubernetes'])).attributes;
    expect(attributes).to.have.property('telemetry.distro.name', 'dash0-nodejs');
    expect(attributes).to.have.property('k8s.pod.uid', 'pod-uid');
    expect(attributes).to.have.property('process.pid', process.pid);
  });

  it('lets attributes from the file take precedence over the Dash0 detectors', () => {
    const attributes = wrapped(
      resourceConfig(['dash0_kubernetes'], [{ name: 'shared.key', value: 'from-file' }]),
    ).attributes;
    expect(attributes).to.have.property('shared.key', 'from-file');
    expect(attributes).to.have.property('k8s.pod.uid', 'pod-uid');
  });

  it('applies the service name fallback when no service name is configured', () => {
    const attributes = wrapped(resourceConfig(['dash0_service_name'])).attributes;
    expect(attributes).to.have.property('service.name', 'from-package-json');
    expect(attributes).to.have.property('service.version', '1.2.3');
  });

  it('applies the service name fallback when the service name is an unknown_service placeholder', () => {
    const attributes = wrapped(
      resourceConfig(['dash0_service_name'], [{ name: 'service.name', value: 'unknown_service' }]),
    ).attributes;
    expect(attributes).to.have.property('service.name', 'from-package-json');
  });

  it('lets other attributes from the file take precedence over the service name fallback', () => {
    const attributes = wrapped(
      resourceConfig(['dash0_service_name'], [{ name: 'service.version', value: '9.9.9' }]),
    ).attributes;
    expect(attributes).to.have.property('service.name', 'from-package-json');
    expect(attributes).to.have.property('service.version', '9.9.9');
  });

  it('does not apply the service name fallback when the file sets a service name', () => {
    const attributes = wrapped(
      resourceConfig(['dash0_service_name'], [{ name: 'service.name', value: 'my-service' }]),
    ).attributes;
    expect(attributes).to.have.property('service.name', 'my-service');
    expect(attributes).to.not.have.property('service.version');
  });

  it('still rejects unknown detector names', () => {
    expect(() => wrapped(resourceConfig(['dash0_kubernetes', 'no_such_detector']))).to.throw();
  });

  it('rejects a detector entry with more than one key', () => {
    const config = {
      'detection/development': { detectors: [{ dash0_kubernetes: {}, host: {} }] },
    };
    expect(() => wrapped(config)).to.throw();
  });

  describe('dash0_aws', () => {
    const awsDetector: ResourceDetector = {
      detect: () => ({
        attributes: {
          'cloud.provider': 'aws',
          'cloud.platform': 'aws_ec2',
          'cloud.region': Promise.resolve('us-west-2'),
          'host.id': 'i-0123456789abcdef0',
        },
      }),
    };
    const beanstalkDetector: ResourceDetector = {
      detect: () => ({
        attributes: { 'cloud.platform': 'aws_elastic_beanstalk', 'service.namespace': 'my-environment' },
      }),
    };
    let logged: string[];

    function wrappedWithAws(enabled: boolean) {
      return wrapCreateResourceFromConfig(original, detectors, {
        detector: awsDetector,
        enabled,
        upstreamKept: () => [beanstalkDetector],
        log: line => logged.push(line),
      });
    }

    async function settled(resource: Resource) {
      await resource.waitForAsyncAttributes?.();
      return resource.attributes;
    }

    beforeEach(() => {
      logged = [];
    });

    it('runs without being named, above upstream detectors', async () => {
      const attributes = await settled(wrappedWithAws(true)(resourceConfig(['host', 'process'])));
      expect(attributes).to.include({ 'cloud.provider': 'aws', 'cloud.region': 'us-west-2' });
      expect(attributes).to.have.property('host.id', 'i-0123456789abcdef0');
      expect(attributes).to.have.property('process.pid', process.pid);
    });

    it('runs for a file without a resource section', async () => {
      const attributes = await settled(wrappedWithAws(true)(undefined));
      expect(attributes).to.have.property('cloud.provider', 'aws');
    });

    it('lets the file attributes take precedence', async () => {
      const config = {
        ...resourceConfig(['host'], [{ name: 'host.id', value: 'from-file' }]),
        attributes_list: 'cloud.region=from-list',
      };
      const attributes = await settled(wrappedWithAws(true)(config));
      expect(attributes).to.include({ 'host.id': 'from-file', 'cloud.region': 'from-list', 'cloud.provider': 'aws' });
    });

    it('does not run when disabled', async () => {
      const attributes = await settled(wrappedWithAws(false)(resourceConfig(['process'])));
      expect(attributes).to.not.have.property('cloud.provider');
    });

    it('runs once when named in the file', async () => {
      const resource = wrappedWithAws(true)(resourceConfig(['process', 'dash0_aws']));
      await settled(resource);
      expect(resource.getRawAttributes().filter(([key]) => key === 'cloud.provider')).to.have.length(1);
    });

    it('drops a dash0_aws entry when disabled, and warns', async () => {
      const attributes = await settled(wrappedWithAws(false)(resourceConfig(['process', 'dash0_aws'])));
      expect(attributes).to.not.have.property('cloud.provider');
      expect(attributes).to.have.property('process.pid', process.pid);
      expect(logged).to.have.length(1);
      expect(logged[0]).to.contain('DASH0_AWS_RESOURCE_DETECTION=false');
    });

    it('takes the place of the EC2, ECS and EKS members of the upstream aws group, and reports it', async () => {
      const attributes = await settled(wrappedWithAws(true)(resourceConfig(['aws', 'process'])));
      expect(attributes).to.have.property('cloud.provider', 'aws');
      expect(logged).to.have.length(1);
      expect(logged[0]).to.contain('upstream aws resource detector');
    });

    it('keeps the Lambda and Beanstalk members of the upstream aws group, ranked below it', async () => {
      const attributes = await settled(wrappedWithAws(true)(resourceConfig(['aws'])));
      expect(attributes).to.include({ 'service.namespace': 'my-environment', 'cloud.platform': 'aws_ec2' });
    });

    it('lets the file attributes take precedence over the kept upstream detectors', async () => {
      const attributes = await settled(
        wrappedWithAws(true)(resourceConfig(['aws'], [{ name: 'service.namespace', value: 'from-file' }])),
      );
      expect(attributes).to.have.property('service.namespace', 'from-file');
    });

    it('does not run the kept upstream detectors without an aws entry', async () => {
      const attributes = await settled(wrappedWithAws(true)(resourceConfig(['process'])));
      expect(attributes).to.not.have.property('service.namespace');
    });

    it('reports each replaced entry', async () => {
      await settled(wrappedWithAws(true)(resourceConfig(['aws', 'process', 'aws'])));
      expect(logged).to.have.length(2);
    });

    it('leaves the upstream aws detector to upstream when disabled', () => {
      expect(() => wrappedWithAws(false)(resourceConfig(['aws']))).to.throw(/aws/);
      expect(logged).to.be.empty;
    });

    it('ranks the other Dash0 detectors below it', async () => {
      const attributes = await settled(wrappedWithAws(true)(resourceConfig(['dash0_kubernetes'])));
      expect(attributes).to.include({ 'k8s.pod.uid': 'pod-uid', 'cloud.provider': 'aws' });
    });
  });

  describe('installation', () => {
    afterEach(() => {
      createFromConfigModule.createResourceFromConfig = original;
    });

    it('patches sdk-node', () => {
      expect(installDeclarativeResourceDetectors(detectors)).to.be.undefined;
      expect(createFromConfigModule.createResourceFromConfig).to.not.equal(original);
      const attributes = createFromConfigModule.createResourceFromConfig(
        resourceConfig(['dash0_distribution']),
      ).attributes;
      expect(attributes).to.have.property('telemetry.distro.name', 'dash0-nodejs');
    });

    it('does not patch a createResourceFromConfig that takes a component registry first', () => {
      const withRegistry = (_registry: unknown, resourceConfig?: unknown) => original(resourceConfig);
      createFromConfigModule.createResourceFromConfig = withRegistry;
      expect(installDeclarativeResourceDetectors(detectors)).to.match(/takes 2 parameters/);
      expect(createFromConfigModule.createResourceFromConfig).to.equal(withRegistry);
    });
  });
});
