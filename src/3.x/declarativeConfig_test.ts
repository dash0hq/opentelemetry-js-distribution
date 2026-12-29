// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { ResourceDetector } from '@opentelemetry/resources';
import { ConfigurationModel } from '@opentelemetry/sdk-config';
import { ComponentProviderRegistry } from '@opentelemetry/sdk-node';
import { AWSXRayPropagator } from '@opentelemetry/propagator-aws-xray';
import { expect } from 'chai';

import {
  CloudDetectorTier,
  compositeDetectorName,
  createDeclarativeConfig,
  DeclarativeConfigOptions,
  defaultSamplerToAlwaysOn,
  detectedResourceOf,
} from './declarativeConfig';
import { awsDisabledButNamedMessage, upstreamAwsReplacedMessage } from '../util/aws/settings';
import { gcpDisabledButNamedMessage, upstreamGcpReplacedMessage } from '../util/gcp/settings';
import { resourceFromAttributes } from '@opentelemetry/resources';

function detector(attributes: Record<string, string>): ResourceDetector {
  return { detect: () => ({ attributes }) };
}

const dash0Detectors: Record<string, ResourceDetector> = {
  dash0_distribution: detector({ 'telemetry.distro.name': 'dash0-nodejs' }),
  dash0_kubernetes: detector({ 'k8s.pod.uid': 'pod-uid', 'shared.key': 'from-dash0' }),
  dash0_service_name: detector({ 'service.name': 'from-package-json', 'service.version': '1.2.3' }),
};

function awsTier(enabled: boolean): CloudDetectorTier {
  return {
    name: 'dash0_aws',
    upstreamName: 'aws',
    detector: detector({ 'cloud.provider': 'aws', 'host.id': 'i-123', 'cloud.platform': 'aws_ec2' }),
    enabled,
    upstreamKept: () => [detector({ 'cloud.platform': 'aws_elastic_beanstalk', 'service.namespace': 'env' })],
    upstreamReplacedMessage: () => upstreamAwsReplacedMessage('The configuration file', 'aws'),
    disabledButNamedMessage: awsDisabledButNamedMessage,
  };
}

/** Returns the dash0_gcp tier, with outOfScope as on App Engine, which dash0_gcp leaves to the upstream detector. */
function gcpTier(enabled: boolean, outOfScope = false): CloudDetectorTier {
  return {
    name: 'dash0_gcp',
    upstreamName: 'gcp',
    detector: outOfScope
      ? detector({})
      : {
          detect: () => ({
            attributes: {
              'cloud.provider': 'gcp',
              'cloud.platform': 'gcp_compute_engine',
              'cloud.region': Promise.resolve('us-central1'),
              // The metadata server did not return a value.
              'host.name': Promise.resolve(undefined),
              'host.id': Promise.resolve('1234567890123456789'),
            },
          }),
        },
    enabled,
    upstreamKept: () => (outOfScope ? [detector({ 'cloud.platform': 'gcp_app_engine', 'faas.name': 'default' })] : []),
    upstreamReplacedMessage: () =>
      outOfScope ? undefined : upstreamGcpReplacedMessage('The configuration file', 'gcp'),
    disabledButNamedMessage: gcpDisabledButNamedMessage,
  };
}

// Stands in for the builtin providers that startNodeSdk merges into the registry.
const upstreamRegistry: ComponentProviderRegistry = {
  ExperimentalResourceDetector: {
    host: () => detector({ 'host.name': 'upstream-host', 'shared.key': 'from-upstream', 'host.id': 'upstream-id' }),
    service: () => detector({ 'service.instance.id': 'instance' }),
    named_service: () => detector({ 'service.name': 'from-upstream' }),
  },
};

function config(detectorNames: string[] | undefined, attributes: { name: string; value: string }[] = []) {
  const resource: NonNullable<ConfigurationModel['resource']> = {};
  if (attributes.length > 0) {
    resource.attributes = attributes;
  }
  if (detectorNames) {
    resource['detection/development'] = { detectors: detectorNames.map(name => ({ [name]: {} })) };
  }
  return { file_format: '1.0', resource } as ConfigurationModel;
}

interface Run {
  config: ConfigurationModel;
  attributes: Record<string, unknown>;
  logged: string[];
}

async function run(model: ConfigurationModel, clouds: CloudDetectorTier[] = [awsTier(false), gcpTier(false)]) {
  const logged: string[] = [];
  const options: DeclarativeConfigOptions = {
    detectors: dash0Detectors,
    clouds,
    log: line => logged.push(line),
  };
  const { componentProviderRegistry, customizeConfig } = createDeclarativeConfig(options);
  customizeConfig(model);
  const registry: ComponentProviderRegistry = {
    ...upstreamRegistry,
    ExperimentalResourceDetector: {
      ...upstreamRegistry.ExperimentalResourceDetector,
      ...componentProviderRegistry.ExperimentalResourceDetector,
    },
  };
  const attributes: Record<string, unknown> = {};
  for (const entry of model.resource?.['detection/development']?.detectors ?? []) {
    const [name] = Object.keys(entry);
    const provider = registry.ExperimentalResourceDetector?.[name];
    if (!provider) {
      continue;
    }
    const detected = provider(registry, {} as any).detect().attributes ?? {};
    for (const [key, value] of Object.entries(detected)) {
      attributes[key] = await value;
    }
  }
  return { config: model, attributes, logged } as Run;
}

function detectorNames(model: ConfigurationModel): string[] {
  return (model.resource?.['detection/development']?.detectors ?? []).map(entry => Object.keys(entry)[0]);
}

describe('declarative configuration', () => {
  describe('sampler default', () => {
    it('sets always_on when the tracer provider declares no sampler', () => {
      const model = { file_format: '1.0', tracer_provider: { processors: [] } } as unknown as ConfigurationModel;
      defaultSamplerToAlwaysOn(model);
      expect(model.tracer_provider?.sampler).to.deep.equal({ always_on: {} });
    });

    it('keeps the sampler the file declares', () => {
      const sampler = { always_off: {} };
      const model = { file_format: '1.0', tracer_provider: { processors: [], sampler } } as ConfigurationModel;
      defaultSamplerToAlwaysOn(model);
      expect(model.tracer_provider?.sampler).to.equal(sampler);
    });

    it('adds no tracer provider', () => {
      const model = { file_format: '1.0' } as ConfigurationModel;
      defaultSamplerToAlwaysOn(model);
      expect(model).to.not.have.property('tracer_provider');
    });
  });

  describe('propagators', () => {
    it('provides xray', () => {
      const { componentProviderRegistry } = createDeclarativeConfig({
        detectors: {},
        clouds: [],
        log: () => {},
      });
      const propagator = componentProviderRegistry.TextMapPropagator?.xray?.({}, {} as any);
      expect(propagator).to.be.instanceOf(AWSXRayPropagator);
    });
  });

  describe('resource detectors', () => {
    it('leaves a file without Dash0 detectors alone', async () => {
      const { config: model } = await run(config(['host']));
      expect(detectorNames(model)).to.deep.equal(['host']);
    });

    it('leaves a file without a resource section alone', async () => {
      const model = { file_format: '1.0' } as ConfigurationModel;
      await run(model);
      expect(model).to.not.have.property('resource');
    });

    it('replaces the detector list with the composite detector', async () => {
      const { config: model } = await run(config(['host', 'dash0_kubernetes']));
      expect(detectorNames(model)).to.deep.equal([compositeDetectorName]);
    });

    it('applies the Dash0 detectors alongside upstream detectors, ranked below them', async () => {
      const { attributes } = await run(config(['dash0_kubernetes', 'host', 'dash0_distribution']));
      expect(attributes).to.include({
        'k8s.pod.uid': 'pod-uid',
        'host.name': 'upstream-host',
        'telemetry.distro.name': 'dash0-nodejs',
        'shared.key': 'from-upstream',
      });
    });

    it('applies the service name fallback when no service name is configured', async () => {
      const { attributes } = await run(config(['dash0_service_name']));
      expect(attributes).to.include({ 'service.name': 'from-package-json', 'service.version': '1.2.3' });
    });

    it('replaces an unknown_service placeholder from the file with the service name fallback', async () => {
      const { config: model, attributes } = await run(
        config(['dash0_service_name'], [{ name: 'service.name', value: 'unknown_service' }]),
      );
      expect(attributes).to.have.property('service.name', 'from-package-json');
      expect(model.resource).to.not.have.property('attributes');
    });

    it('does not apply the service name fallback when the file sets a service name', async () => {
      const { attributes } = await run(config(['dash0_service_name'], [{ name: 'service.name', value: 'my-service' }]));
      expect(attributes).to.not.have.property('service.name');
      expect(attributes).to.not.have.property('service.version');
    });

    it('does not apply the service name fallback when an upstream detector sets a service name', async () => {
      const { attributes } = await run(config(['dash0_service_name', 'named_service']));
      expect(attributes).to.have.property('service.name', 'from-upstream');
      expect(attributes).to.not.have.property('service.version');
    });

    it('skips unknown detector names', async () => {
      const { attributes } = await run(config(['dash0_kubernetes', 'no_such_detector']));
      expect(attributes).to.have.property('k8s.pod.uid', 'pod-uid');
    });

    it('leaves a detector entry with more than one key to upstream', async () => {
      const model = {
        file_format: '1.0',
        resource: { 'detection/development': { detectors: [{ dash0_kubernetes: {}, host: {} }] } },
      } as unknown as ConfigurationModel;
      await run(model);
      expect(model.resource?.['detection/development']?.detectors).to.deep.equal([{ dash0_kubernetes: {}, host: {} }]);
    });

    describe('dash0_aws', () => {
      it('runs without being named, above upstream detectors', async () => {
        const { attributes } = await run(config(['host']), [awsTier(true)]);
        expect(attributes).to.include({ 'cloud.provider': 'aws', 'host.id': 'i-123', 'host.name': 'upstream-host' });
      });

      it('runs for a file without a resource section', async () => {
        const model = { file_format: '1.0' } as ConfigurationModel;
        const { attributes } = await run(model, [awsTier(true)]);
        expect(attributes).to.have.property('cloud.provider', 'aws');
      });

      it('does not run when disabled', async () => {
        const { attributes } = await run(config(['host', 'dash0_kubernetes']));
        expect(attributes).to.not.have.property('cloud.provider');
      });

      it('drops a dash0_aws entry when disabled, and warns', async () => {
        const { config: model, logged } = await run(config(['host', 'dash0_aws']));
        expect(detectorNames(model)).to.deep.equal(['host']);
        expect(logged).to.deep.equal([awsDisabledButNamedMessage()]);
      });

      it('takes the place of the upstream aws group, keeps its Lambda and Beanstalk members below it, and reports it', async () => {
        const { attributes, logged } = await run(config(['aws']), [awsTier(true)]);
        expect(attributes).to.include({ 'cloud.platform': 'aws_ec2', 'service.namespace': 'env' });
        expect(logged).to.deep.equal([upstreamAwsReplacedMessage('The configuration file', 'aws')]);
      });

      it('does not run the kept upstream detectors without an aws entry', async () => {
        const { attributes } = await run(config(['host']), [awsTier(true)]);
        expect(attributes).to.not.have.property('service.namespace');
      });

      it('ranks the other Dash0 detectors below it', async () => {
        const { attributes } = await run(config(['dash0_kubernetes']), [awsTier(true)]);
        expect(attributes).to.include({ 'k8s.pod.uid': 'pod-uid', 'cloud.provider': 'aws' });
      });
    });

    describe('dash0_gcp', () => {
      it('runs without being named, above upstream detectors, and keeps their value where it finds none', async () => {
        const { attributes } = await run(config(['host']), [gcpTier(true)]);
        expect(attributes).to.include({
          'cloud.provider': 'gcp',
          'cloud.region': 'us-central1',
          'host.id': '1234567890123456789',
          'host.name': 'upstream-host',
        });
      });

      it('does not run when disabled', async () => {
        const { attributes } = await run(config(['host', 'dash0_kubernetes']), [gcpTier(false)]);
        expect(attributes).to.not.have.property('cloud.provider');
      });

      it('drops a dash0_gcp entry when disabled, and warns', async () => {
        const { config: model, logged } = await run(config(['host', 'dash0_gcp']));
        expect(detectorNames(model)).to.deep.equal(['host']);
        expect(logged).to.deep.equal([gcpDisabledButNamedMessage()]);
      });

      it('drops a dash0_gcp entry when disabled while dash0_aws is enabled', async () => {
        const { attributes, logged } = await run(config(['host', 'dash0_gcp']), [awsTier(true), gcpTier(false)]);
        expect(attributes).to.include({ 'cloud.provider': 'aws', 'host.name': 'upstream-host' });
        expect(logged).to.deep.equal([gcpDisabledButNamedMessage()]);
      });

      it('takes the place of the upstream gcp detector, and reports each entry', async () => {
        const { attributes, logged } = await run(config(['gcp', 'host', 'gcp']), [gcpTier(true)]);
        expect(attributes).to.include({ 'cloud.platform': 'gcp_compute_engine', 'host.name': 'upstream-host' });
        const message = upstreamGcpReplacedMessage('The configuration file', 'gcp');
        expect(logged).to.deep.equal([message, message]);
      });

      it('runs the upstream gcp detector on the platforms it leaves to upstream, without a log line', async () => {
        const { attributes, logged } = await run(config(['gcp']), [gcpTier(true, true)]);
        expect(attributes).to.include({ 'cloud.platform': 'gcp_app_engine', 'faas.name': 'default' });
        expect(logged).to.be.empty;
      });

      it('does not run the upstream gcp detector without a gcp entry', async () => {
        const { attributes } = await run(config(['host']), [gcpTier(true, true)]);
        expect(attributes).to.not.have.property('cloud.platform');
      });

      it('leaves the upstream gcp detector to upstream when disabled', async () => {
        const { config: model, logged } = await run(config(['gcp']));
        expect(detectorNames(model)).to.deep.equal(['gcp']);
        expect(logged).to.be.empty;
      });

      it('runs alongside dash0_aws', async () => {
        const { attributes, logged } = await run(config(['aws', 'gcp', 'dash0_aws', 'dash0_gcp', 'host']), [
          awsTier(true),
          gcpTier(true),
        ]);
        expect(attributes).to.include({ 'service.namespace': 'env', 'cloud.region': 'us-central1' });
        expect(logged).to.have.length(2);
      });
    });
  });

  describe('detectedResourceOf', () => {
    it('keeps the first value that is not null for each key, also when it is pending', async () => {
      const resource = resourceFromAttributes({ a: 'low', b: 'low' }).merge(
        resourceFromAttributes({ a: Promise.resolve('high') as any, b: Promise.resolve(undefined) as any }),
      );
      const { attributes } = detectedResourceOf(resource);
      expect(await attributes?.a).to.equal('high');
      expect(await attributes?.b).to.equal('low');
    });
  });
});
