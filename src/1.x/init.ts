// SPDX-FileCopyrightText: Copyright 2024 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { SpanKind, trace } from '@opentelemetry/api';
import { getNodeAutoInstrumentations, getResourceDetectors } from '@opentelemetry/auto-instrumentations-node-1.x';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto-1.x';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto-1.x';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto-1.x';
import { containerDetector } from '@opentelemetry/resource-detector-container-1.x';
import {
  Detector,
  DetectorSync,
  envDetector,
  hostDetector,
  processDetector,
  Resource,
} from '@opentelemetry/resources-1.x';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs-1.x';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics-1.x';
import { NodeSDK, NodeSDKConfiguration } from '@opentelemetry/sdk-node-1.x';
import { AlwaysOnSampler, BatchSpanProcessor, Sampler, SpanProcessor } from '@opentelemetry/sdk-trace-base-1.x';
import { ConsoleSpanExporter } from '@opentelemetry/sdk-trace-node-1.x';

import AwsDetector from './detectors/node/opentelemetry-resource-detector-aws';
import Dash0GcpDetector from './detectors/node/opentelemetry-resource-detector-gcp';
import PodUidDetector from './detectors/node/opentelemetry-resource-detector-kubernetes-pod';
import ServiceNameFallbackDetector from './detectors/node/opentelemetry-resource-detector-service-name-fallback';
import {
  awsDetectionEnabled,
  resourceAttributeKeysFromEnvironment,
  withoutReplacedUpstreamAwsDetectors,
} from '../util/aws/settings';
import { gcpDetectionEnabled, replacesUpstreamGcpDetector, withoutUpstreamGcpDetector } from '../util/gcp/settings';
import {
  hasOptedIn,
  hasOptedOut,
  parseNumericEnvironmentVariableWithDefault,
  tracesSamplerIsSet,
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

printDebugStdout('Starting NodeSDK.');

let sdkShutdownHasBeenCalled = false;

// Note: There is a check in index.ts that this env var is set.
const baseUrl = process.env.DASH0_OTEL_COLLECTOR_BASE_URL;

const configuration: Partial<NodeSDKConfiguration> = {
  // Ignore TS2322 triggered by different import paths due to custom package aliases being used in package.json
  // ("@opentelemetry/sdk-trace-base-1.x": "npm:@opentelemetry/sdk-trace-base@1.30.1" etc.)
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  spanProcessors: spanProcessors(),
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  metricReader: metricsReader(),
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  logRecordProcessor: logRecordProcessor(),
  instrumentations: [
    //
    getNodeAutoInstrumentations(createInstrumentationConfig()),
    kafkaJsInstrumentation,
  ],
  resource: resource(),
  resourceDetectors: resourceDetectors(),
  sampler: defaultSampler(),
};

const sdk = new NodeSDK(configuration);

sdk.start();

createBootstrapSpanIfRequested();
installProcessExitHandlers();

printDebugStdout('NodeSDK started.');

/**
 * Returns always_on if OTEL_TRACES_SAMPLER is unset or blank, so that this process records its spans whatever the
 * sampled flag of an incoming parent says. Otherwise returns undefined, and the tracer provider builds the sampler the
 * user named.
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
  return new BatchLogRecordProcessor(
    new OTLPLogExporter({
      url: `${baseUrl}/v1/logs`,
    }),
  );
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

function resource() {
  const distroResourceAttributes: any = {
    'telemetry.distro.name': 'dash0-nodejs',
  };
  if (version) {
    distroResourceAttributes['telemetry.distro.version'] = version;
  }
  return new Resource(distroResourceAttributes);
}

function resourceDetectors(): (Detector | DetectorSync)[] {
  // Copy the behavior of the NodeSDK constructor with regard to resource detectors, but add the Dash0 detectors.
  // https://github.com/open-telemetry/opentelemetry-js/blob/73fddf9b5e7a93bd4cf21c2dbf444cee31d26c88/experimental/packages/opentelemetry-sdk-node/src/sdk.ts#L126-L132
  const awsEnabled = awsDetectionEnabled();
  let detectors: (Detector | DetectorSync)[];
  const configuredDetectors = process.env.OTEL_NODE_RESOURCE_DETECTORS;
  if (configuredDetectors != null) {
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
      // The shutdown is still in progress and might keep the event loop alive for much longer than the timeout, for
      // example via the OTLP exporters' retry backoff timers when the collector is unreachable. Exit explicitly
      // (keeping process.exitCode) instead of waiting for the event loop to drain.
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
