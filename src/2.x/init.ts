// SPDX-FileCopyrightText: Copyright 2025 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { SpanKind, metrics, trace } from '@opentelemetry/api';
import { getNodeAutoInstrumentations, getResourceDetectors } from '@opentelemetry/auto-instrumentations-node';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { AWSXRayPropagator } from '@opentelemetry/propagator-aws-xray';
import { containerDetector } from '@opentelemetry/resource-detector-container';
import {
  ResourceDetector,
  envDetector,
  hostDetector,
  processDetector,
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK, NodeSDKConfiguration, startNodeSDK } from '@opentelemetry/sdk-node';
import { AlwaysOnSampler, BatchSpanProcessor, Sampler, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ConsoleSpanExporter } from '@opentelemetry/sdk-trace-node';

import { installDeclarativePropagators } from './declarativePropagators';
import {
  CloudDetectorTier,
  installDeclarativeResourceDetectors,
  serviceNameDetectorName,
} from './declarativeResourceDetectors';
import { installDeclarativeSamplerDefault } from './declarativeSampler';
import AwsDetector from './detectors/node/opentelemetry-resource-detector-aws';
import Dash0GcpDetector from './detectors/node/opentelemetry-resource-detector-gcp';
import PodUidDetector from './detectors/node/opentelemetry-resource-detector-kubernetes-pod';
import ServiceNameFallbackDetector from './detectors/node/opentelemetry-resource-detector-service-name-fallback';
import { createPropagator } from './propagator';
import {
  ConfigFile,
  defaultOtlpEndpointFromCollectorBaseUrl,
  resolveConfigFile,
  withConfigFileInEnv,
} from '../util/configFile';
import {
  awsDetectionEnabled,
  awsDetectorName,
  awsDisabledButNamedMessage,
  isReplacedUpstreamAwsDetector,
  resourceAttributeKeysFromEnvironment,
  upstreamAwsDetectorName,
  upstreamAwsReplacedMessage,
  withoutReplacedUpstreamAwsDetectors,
} from '../util/aws/settings';
import {
  gcpDetectionEnabled,
  gcpDetectorName,
  gcpDisabledButNamedMessage,
  replacesUpstreamGcpDetector,
  upstreamGcpDetectorName,
  upstreamGcpReplacedMessage,
  withoutUpstreamGcpDetector,
} from '../util/gcp/settings';
import {
  hasOptedIn,
  hasOptedOut,
  parseNumericEnvironmentVariableWithDefault,
  tracesSamplerIsSet,
  withEnvironmentVariable,
} from '../util/environment';
import { kafkaJsInstrumentation } from '../util/kafkajs';

const logPrefix = 'Dash0 OpenTelemetry distribution for Node.js:';
const debugOutput = hasOptedIn('DASH0_DEBUG');

let packageJson;
let version: string;
try {
  // In the published package, the transpiled JS files are in dist/src/(1.x|2.x)/init.js, therefore the relative path to
  // package.json is three levels above the directory of init.js.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  packageJson = require('../../../package.json');
} catch (e1) {
  try {
    // In development, the directory is just src/(1.x|2.x)/, therefore the relative path to package.json is only two
    // levels above.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    packageJson = require('../../package.json');
  } catch (e2) {
    printDebugStderr(
      'Unable to find our own package.json file, will not transmit telemetry.distro.version. This warning can be safely ignored.',
      e1,
      e2,
    );
  }
}

if (packageJson) {
  // Since we read the package.json from two possible relative paths, we are extra-careful to make sure we actually are
  // reading from our own package.json file, hence the name check.
  if (packageJson.name === '@dash0/opentelemetry') {
    version = packageJson.version;
  } else {
    printDebugStderr(
      `Unexpected package name in our own package.json: ${packageJson.name}, will not transmit telemetry.distro.version. This warning can be safely ignored.`,
    );
  }
}

let sdkShutdownHasBeenCalled = false;

// Note: There is a check in index.ts that a configuration file or DASH0_OTEL_COLLECTOR_BASE_URL is present.
const configFile = resolveConfigFile();
const baseUrl = process.env.DASH0_OTEL_COLLECTOR_BASE_URL;

const sdk: { shutdown: () => Promise<void> } = configFile
  ? startSdkFromConfigFile(configFile)
  : startSdkFromEnvironment();

createBootstrapSpanIfRequested();
installProcessExitHandlers();

function startSdkFromEnvironment(): NodeSDK {
  printDebugStdout('Starting NodeSDK.');
  const configuration: Partial<NodeSDKConfiguration> = {
    spanProcessors: spanProcessors(),
    metricReader: metricsReader(),
    logRecordProcessor: logRecordProcessor(),
    instrumentations: instrumentations(),
    resource: defaultResource().merge(distroResource()),
    resourceDetectors: resourceDetectors(),
    textMapPropagator: createPropagator(),
    sampler: defaultSampler(),
  };
  const nodeSdk = new NodeSDK(configuration);
  nodeSdk.start();
  printDebugStdout('NodeSDK started.');
  return nodeSdk;
}

function startSdkFromConfigFile(configFile: ConfigFile) {
  // With a configuration file, the file is the complete SDK configuration: startNodeSDK builds all providers,
  // exporters and the resource from it, and only accepts the instrumentations from us. Environment variables other
  // than those the file references via ${...} substitution are ignored, as the specification requires. This also means
  // that DASH0_DEBUG_PRINT_SPANS does not apply, and that the Dash0 resource detectors and the telemetry.distro.*
  // attributes only apply if the file names them as detectors (see declarativeResourceDetectors.ts). dash0_aws and
  // dash0_gcp are the exception: each runs unless its opt-out variable is false, whether the file names it or not.
  defaultOtlpEndpointFromCollectorBaseUrl();
  printDebugStdout(`Starting OpenTelemetry SDK from configuration file ${configFile.path}.`);
  const installError = installDeclarativeResourceDetectors(
    {
      dash0_distribution: { detect: () => ({ attributes: distroResource().attributes }) },
      dash0_kubernetes: new PodUidDetector(),
      [serviceNameDetectorName]: new ServiceNameFallbackDetector({ declarative: true }),
    },
    cloudDetectorTiers(),
  );
  if (installError) {
    console.error(
      logPrefix,
      `Cannot register the Dash0 resource detectors for configuration files (${installError}). AWS and GCP resource detection are off, and a configuration file that names dash0_aws, dash0_gcp, dash0_distribution, dash0_kubernetes or dash0_service_name as a resource detector will fail to load.`,
    );
  }
  const propagatorInstallError = installDeclarativePropagators({ xray: () => new AWSXRayPropagator() });
  if (propagatorInstallError) {
    console.error(
      logPrefix,
      `Cannot register the xray propagator for configuration files (${propagatorInstallError}). A configuration file that names xray as a propagator will fail to load.`,
    );
  }
  const samplerInstallError = installDeclarativeSamplerDefault();
  if (samplerInstallError) {
    console.error(
      logPrefix,
      `Cannot default the sampler to always_on for configuration files (${samplerInstallError}). A configuration file that declares no sampler will use the SDK default parent_based with an always_on root.`,
    );
  }
  // startNodeSDK does not throw on an invalid or missing file, it logs the problem via diag and returns a no-op SDK.
  const configuredInstrumentations = instrumentations();
  const sdk = withConfigFileInEnv(configFile, () => startNodeSDK({ instrumentations: configuredInstrumentations }));
  // Workaround: startNodeSDK (sdk-node 0.222) registers the instrumentations before it creates and registers the global
  // MeterProvider. Unlike the trace and logs APIs, the metrics API has no proxy provider, so the instrumentations would
  // stay bound to the no-op MeterProvider and never record any metrics. Rebind them now that the global MeterProvider is
  // set.
  const meterProvider = metrics.getMeterProvider();
  configuredInstrumentations.flat().forEach(instrumentation => instrumentation.setMeterProvider(meterProvider));
  printDebugStdout('OpenTelemetry SDK started from configuration file.');
  return sdk;
}

/** Returns dash0_aws and dash0_gcp for a configuration file, with the upstream detectors each replaces or keeps. */
function cloudDetectorTiers(): CloudDetectorTier[] {
  const log = (line: string) => console.error(logPrefix, line);
  const upstream = (name: string) =>
    withEnvironmentVariable('OTEL_NODE_RESOURCE_DETECTORS', name, getResourceDetectors);
  return [
    {
      name: awsDetectorName,
      upstreamName: upstreamAwsDetectorName,
      detector: new AwsDetector(),
      enabled: awsDetectionEnabled(),
      upstreamKept: () =>
        upstream(upstreamAwsDetectorName).filter(detector => !isReplacedUpstreamAwsDetector(detector)),
      upstreamReplacedMessage: () => upstreamAwsReplacedMessage('The configuration file', upstreamAwsDetectorName),
      disabledButNamedMessage: awsDisabledButNamedMessage,
      log,
    },
    {
      name: gcpDetectorName,
      upstreamName: upstreamGcpDetectorName,
      detector: new Dash0GcpDetector(),
      enabled: gcpDetectionEnabled(),
      // On the platforms dash0_gcp leaves to upstream, a gcp entry runs the upstream GCP detector.
      upstreamKept: () => (replacesUpstreamGcpDetector() ? [] : upstream(upstreamGcpDetectorName)),
      upstreamReplacedMessage: () =>
        replacesUpstreamGcpDetector()
          ? upstreamGcpReplacedMessage('The configuration file', upstreamGcpDetectorName)
          : undefined,
      disabledButNamedMessage: gcpDisabledButNamedMessage,
      log,
    },
  ];
}

function instrumentations() {
  return [
    //
    getNodeAutoInstrumentations(createInstrumentationConfig()),
    kafkaJsInstrumentation,
  ];
}

/**
 * Returns always_on if OTEL_TRACES_SAMPLER is unset or blank, so that this process records its spans whatever the
 * sampled flag of an incoming parent says. Otherwise returns undefined, and NodeSDK builds the sampler the user named.
 */
function defaultSampler(): Sampler | undefined {
  return tracesSamplerIsSet() ? undefined : new AlwaysOnSampler();
}

function spanProcessors(): SpanProcessor[] {
  const spanProcessors: SpanProcessor[] = [
    new BatchSpanProcessor(
      new OTLPTraceExporter({
        url: `${baseUrl}/v1/traces`,
      }),
    ),
  ];

  if (process.env.DASH0_DEBUG_PRINT_SPANS != null && process.env.DASH0_DEBUG_PRINT_SPANS.toLowerCase() === 'true') {
    spanProcessors.push(new BatchSpanProcessor(new ConsoleSpanExporter()));
  }
  return spanProcessors;
}

function metricsReader(): PeriodicExportingMetricReader {
  // Implement support for config of metric export timeout/interval via environment variables here in the distribution
  // until https://github.com/open-telemetry/opentelemetry-js/issues/4655 has been implemented.
  // The default values are taken from
  // https://github.com/open-telemetry/opentelemetry-js/blob/812c774998fb60a0c666404ae71b1d508e0568f4/packages/sdk-metrics/src/export/PeriodicExportingMetricReader.ts#L97-L98
  const exportIntervalMillis = parseNumericEnvironmentVariableWithDefault('OTEL_METRIC_EXPORT_INTERVAL', 60000);
  const exportTimeoutMillis = parseNumericEnvironmentVariableWithDefault('OTEL_METRIC_EXPORT_TIMEOUT', 30000);

  return new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: `${baseUrl}/v1/metrics`,
    }),
    exportIntervalMillis,
    exportTimeoutMillis,
  });
}

function logRecordProcessor() {
  return new BatchLogRecordProcessor({
    exporter: new OTLPLogExporter({
      url: `${baseUrl}/v1/logs`,
    }),
  });
}

function createInstrumentationConfig(): any {
  const instrumentationConfig: any = {};
  if (!hasOptedIn('DASH0_ENABLE_FS_INSTRUMENTATION')) {
    instrumentationConfig['@opentelemetry/instrumentation-fs'] = {
      enabled: false,
    };
  }
  return instrumentationConfig;
}

function distroResource() {
  const distroResourceAttributes: any = {
    'telemetry.distro.name': 'dash0-nodejs',
  };
  if (version) {
    distroResourceAttributes['telemetry.distro.version'] = version;
  }
  return resourceFromAttributes(distroResourceAttributes);
}

function resourceDetectors(): ResourceDetector[] {
  // Copy the behavior of the NodeSDK constructor with regard to resource detectors and OTEL_NODE_RESOURCE_DETECTORS,
  // but add the Dash0 detectors.
  // https://github.com/open-telemetry/opentelemetry-js/blob/6f753cca7e48466d8dad1ddf372f0e6caa60c256/experimental/packages/opentelemetry-sdk-node/src/sdk.ts#L247-L257
  const awsEnabled = awsDetectionEnabled();
  let detectors: ResourceDetector[];
  const configuredDetectors = getStringFromEnv('OTEL_NODE_RESOURCE_DETECTORS');
  if (configuredDetectors) {
    detectors = getResourceDetectors();
    if (awsEnabled) {
      detectors = withoutReplacedUpstreamAwsDetectors(detectors, configuredDetectors, line =>
        console.error(logPrefix, line),
      );
    }
    if (replacesUpstreamGcpDetector()) {
      detectors = withoutUpstreamGcpDetector(detectors, configuredDetectors, line => console.error(logPrefix, line));
    }
  } else {
    detectors = [envDetector, processDetector, containerDetector, hostDetector];
  }
  if (awsEnabled) {
    // After the generic detectors, so that host.id is the instance ID.
    detectors.push(new AwsDetector({ explicitKeys: () => resourceAttributeKeysFromEnvironment(process.env) }));
  }
  if (gcpDetectionEnabled()) {
    // After the generic detectors, so that host.id is the instance ID.
    detectors.push(new Dash0GcpDetector({ explicitKeys: () => resourceAttributeKeysFromEnvironment(process.env) }));
  }
  detectors.push(new PodUidDetector());
  detectors.push(new ServiceNameFallbackDetector());
  return detectors;
}

function createBootstrapSpanIfRequested() {
  if (process.env.DASH0_BOOTSTRAP_SPAN != null) {
    const tracer = trace.getTracer('dash0-nodejs-distribution');
    tracer //
      .startSpan(process.env.DASH0_BOOTSTRAP_SPAN, {
        root: true,
        kind: SpanKind.INTERNAL,
      })
      .end();
  }
}

function installProcessExitHandlers() {
  if (hasOptedIn('DASH0_FLUSH_ON_SIGTERM_SIGINT')) {
    printDebugStdout('Installing process exit handler for SIGTERM/SIGINT.');
    (['SIGTERM', 'SIGINT'] as const).forEach(signal => {
      process.once(signal, () => onProcessExit(signal));
    });
  }

  if (!hasOptedOut('DASH0_FLUSH_ON_EMPTY_EVENT_LOOP')) {
    printDebugStdout('Installing process exit handler.');
    // Node.js passes process.exitCode to beforeExit listeners, which must not be mistaken for a signal.
    process.once('beforeExit', () => onProcessExit());
  }
}

async function onProcessExit(signal?: NodeJS.Signals) {
  if (signal) {
    printDebugStdout('Running process exit handler for signal:', signal);
  } else {
    printDebugStdout('Running process exit handler.');
  }
  let timedOut = false;
  try {
    timedOut = await executePromiseWithTimeout(gracefulSdkShutdown(), 500);
  } finally {
    if (signal) {
      // The once listener is gone, so re-raising the signal terminates the process with the default action.
      printDebugStdout('Re-raising signal', signal);
      process.kill(process.pid, signal);
    } else if (timedOut) {
      printDebugStdout('Timeout for graceful SDK shutdown exceeded, exiting.');
      process.exit();
    }
  }
}

async function gracefulSdkShutdown() {
  if (sdkShutdownHasBeenCalled) {
    printDebugStdout('Ignoring repeated request for graceful SDK shutdown.');
    return;
  }

  try {
    printDebugStdout('Triggering graceful SDK shutdown.');
    sdkShutdownHasBeenCalled = true;
    await sdk.shutdown();

    printDebugStdout('OpenTelemetry SDK has been shut down successfully.');
  } catch (err) {
    console.error(logPrefix, 'Error shutting down the OpenTelemetry SDK:', err);
  }
}

/** Resolves to true if the timeout elapsed before the promise settled. */
function executePromiseWithTimeout(promise: Promise<any>, timeoutMillis: number): Promise<boolean> {
  let setTimeoutId: NodeJS.Timeout;
  const timeoutPromise = new Promise<boolean>(resolve => {
    setTimeoutId = setTimeout(() => {
      resolve(true);
    }, timeoutMillis);
  });

  return Promise.race([
    //
    promise.then(() => false),
    timeoutPromise,
  ]).finally(() => {
    if (setTimeoutId) {
      clearTimeout(setTimeoutId);
    }
  });
}

function getStringFromEnv(key: string): string | undefined {
  const raw = process.env[key];
  if (raw == null || raw.trim() === '') {
    return undefined;
  }
  return raw;
}

function printDebugStdout(message: string, ...additional: any[]) {
  if (debugOutput) {
    console.log(logPrefix, message, ...additional);
  }
}

function printDebugStderr(message: string, ...additional: any[]) {
  if (debugOutput) {
    console.error(logPrefix, message, ...additional);
  }
}
