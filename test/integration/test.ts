// SPDX-FileCopyrightText: Copyright 2024 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { SpanKind } from '@opentelemetry/api';
import { expect } from 'chai';
import { constants as fsConstants } from 'node:fs';
import { access, copyFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';

import { ExportTraceServiceRequest } from '../collector/types/opentelemetry/proto/collector/trace/v1/trace_service';
import { SeverityNumber } from '../collector/types/opentelemetry/proto/logs/v1/logs';
import { Resource } from '../collector/types/opentelemetry/proto/resource/v1/resource';
import delay from '../util/delay';
import {
  expectLogRecordAttribute,
  expectMetricDataPointAttribute,
  expectResourceAttribute,
  expectSpanAttribute,
} from '../util/expectAttribute';
import { expectMatchingLogRecord } from '../util/expectMatchingLogRecord';
import { expectMatchingMetric } from '../util/expectMatchingMetric';
import { expectMatchingSpan } from '../util/expectMatchingSpan';
import { runNpmCommand } from '../util/runCommand';
import waitUntil from '../util/waitUntil';
import ChildProcessWrapper, { ChildProcessWrapperOptions, defaultAppConfiguration } from './ChildProcessWrapper';
import FakeEcsMetadataServer from './fakeEcsMetadataServer';
import FakeGcpMetadataServer from './fakeGcpMetadataServer';
import { collector } from './rootHooks';
import { skipWhenNodeJsVersionIsSmallerThan } from './constants';
import { defaultConfigFile } from '../../src/util/configFile';
import { initFileForNodeJsVersion, sdk1xInitFile } from '../../src/versionMapping';

const { fail } = expect;

const appPort = 1302;
const ecsMetadataPort = 1303;
const gcpMetadataPort = 1304;
let expectedDistroVersion: number;

function usesSdk1x() {
  return initFileForNodeJsVersion(process.version) === sdk1xInitFile;
}

// The 1.x line still emits the old HTTP semantic conventions; the 2.x line only emits the stable ones.
const httpServerDurationMetric = usesSdk1x() ? 'http.server.duration' : 'http.server.request.duration';
const httpMethodAttribute = usesSdk1x() ? 'http.method' : 'http.request.method';
const httpUserAgentAttribute = usesSdk1x() ? 'http.user_agent' : 'user_agent.original';
const testUserAgent = 'dash0-nodejs-integration-test/1.0';

describe('attach', () => {
  before(async function () {
    if (semver.lt(process.version, skipWhenNodeJsVersionIsSmallerThan)) {
      this.skip();
      return;
    }

    await runNpmCommand('ci --quiet --no-fund --no-audit', 'test/apps/express-typescript');
    expectedDistroVersion = JSON.parse(String(await readFile('package.json'))).version;
  });

  beforeEach(async function () {
    collector().clear();
  });

  describe('basic signals', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should attach via --require and capture spans', async () => {
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [
            span => expect(span.kind).to.equal(SpanKind.SERVER, 'span kind should be server'),
            span => expectSpanAttribute(span, 'http.route', '/ohai'),
            span => expectSpanAttribute(span, httpUserAgentAttribute, testUserAgent),
          ],
        );
      });
    });

    it('should attach via --require and capture metrics', async () => {
      await waitUntil(async () => {
        const metrics = await sendHttpRequestAndFetchMetrics();
        expectMatchingMetric(
          metrics,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [
            metric => expect(metric.name).to.equal(httpServerDurationMetric),
            metric => {
              const dataPoints = metric.histogram?.data_points;
              expect(dataPoints).to.exist;
              expect(dataPoints).to.not.be.empty;
              dataPoints?.forEach(dataPoint => {
                expectMetricDataPointAttribute(dataPoint, httpMethodAttribute, 'GET');
                expectMetricDataPointAttribute(dataPoint, 'http.route', '/ohai');
              });
            },
          ],
        );
      });
    });

    it('should attach via --require and capture logs', async () => {
      await waitUntil(async () => {
        const logs = await sendHttpRequestAndFetchLogRecords();
        expectMatchingLogRecord(
          logs,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [
            logRecord => expect(logRecord.body).to.deep.equal({ string_value: 'log body' }),
            logRecord =>
              expect(logRecord.severity_number).to.equal(
                SeverityNumber.SEVERITY_NUMBER_INFO,
                'severity number should be info',
              ),
            logRecord => expect(logRecord.severity_text).to.equal('INFO'),
            logRecord => expectLogRecordAttribute(logRecord, 'log.type', 'LogRecord'),
          ],
        );
      });
    });
  });

  describe('pod uid detection', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appConfiguration.emulateKubernetesPodUid = true;
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should attach via --require and detect the pod uid', async () => {
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [resource => expectResourceAttribute(resource, 'k8s.pod.uid', 'f57400dc-94ce-4806-a52e-d2726f448f15')],
          [
            span => expect(span.kind).to.equal(SpanKind.SERVER, 'span kind should be server'),
            span => expectSpanAttribute(span, 'http.route', '/ohai'),
          ],
        );
      });
    });
  });

  describe('service name fallback', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should attach via --require and derive a service name from the package.json file', async () => {
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'service.name', 'dash0-app-under-test-express-typescript'),
            resource => expectResourceAttribute(resource, 'service.version', '1.0.0'),
          ],
          [
            span => expect(span.kind).to.equal(SpanKind.SERVER, 'span kind should be server'),
            span => expectSpanAttribute(span, 'http.route', '/ohai'),
          ],
        );
      });
    });
  });

  describe('AWS resource detection', () => {
    const ecsMetadata = new FakeEcsMetadataServer(ecsMetadataPort, 'ecs-fargate-service-task');
    let appUnderTest: ChildProcessWrapper;

    function ecsAppConfiguration(): ChildProcessWrapperOptions {
      const appConfiguration = defaultAppConfiguration(appPort);
      appConfiguration.env!.ECS_CONTAINER_METADATA_URI_V4 = ecsMetadata.uri;
      return appConfiguration;
    }

    before(async () => {
      await ecsMetadata.start();
    });

    after(async () => {
      await ecsMetadata.stop();
    });

    afterEach(async () => {
      await appUnderTest?.stop();
    });

    it('should add the ECS attributes, below the attributes the user sets', async () => {
      const appConfiguration = ecsAppConfiguration();
      appConfiguration.env!.OTEL_RESOURCE_ATTRIBUTES = 'cloud.availability_zone=user-set';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'cloud.provider', 'aws'),
            resource => expectResourceAttribute(resource, 'cloud.platform', 'aws_ecs'),
            resource => expectResourceAttribute(resource, 'cloud.account.id', '123456789012'),
            resource => expectResourceAttribute(resource, 'aws.ecs.service.name', 'resdet-probe-svc'),
            resource =>
              expectResourceAttribute(resource, 'container.image.name', 'public.ecr.aws/amazonlinux/amazonlinux'),
            resource => expectResourceAttribute(resource, 'cloud.availability_zone', 'user-set'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
    });

    it('should use dash0_aws in place of aws in OTEL_NODE_RESOURCE_DETECTORS', async () => {
      const appConfiguration = ecsAppConfiguration();
      appConfiguration.env!.OTEL_NODE_RESOURCE_DETECTORS = 'env,host,aws';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'aws.ecs.service.name', 'resdet-probe-svc'),
            resource => expect(resource.attributes.map(a => a.key)).to.include('host.name'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
      expect(appUnderTest.getCapturedStderr()).to.include(
        'OTEL_NODE_RESOURCE_DETECTORS names the upstream aws resource detector; using dash0_aws in place of its EC2, ECS and EKS detectors.',
      );
    });

    it('should add nothing with DASH0_AWS_RESOURCE_DETECTION=false', async () => {
      const appConfiguration = ecsAppConfiguration();
      appConfiguration.env!.DASH0_AWS_RESOURCE_DETECTION = 'false';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expect(resource.attributes.map(a => a.key)).to.not.include('cloud.provider'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
    });
  });

  describe('GCP resource detection', () => {
    const cloudRun = FakeGcpMetadataServer.fixture('cloud-run-service-gen2');
    // The upstream GCP detector, kept on App Engine, first checks that the server answers for instance.
    const gcpMetadata = new FakeGcpMetadataServer(gcpMetadataPort, { ...cloudRun.responses, instance: '{}' });
    let appUnderTest: ChildProcessWrapper;

    function gcpAppConfiguration(platformEnv: Record<string, string> = cloudRun.env): ChildProcessWrapperOptions {
      const appConfiguration = defaultAppConfiguration(appPort);
      // The app's own variables win, e.g. PORT, which Cloud Run sets too.
      appConfiguration.env = { ...platformEnv, ...appConfiguration.env, GCE_METADATA_HOST: gcpMetadata.host };
      return appConfiguration;
    }

    before(async () => {
      await gcpMetadata.start();
    });

    after(async () => {
      await gcpMetadata.stop();
    });

    afterEach(async () => {
      await appUnderTest?.stop();
    });

    it('should add the Cloud Run attributes, below the attributes the user sets', async () => {
      const appConfiguration = gcpAppConfiguration();
      appConfiguration.env!.OTEL_RESOURCE_ATTRIBUTES = 'cloud.region=user-set';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'cloud.provider', 'gcp'),
            resource => expectResourceAttribute(resource, 'cloud.platform', 'gcp_cloud_run'),
            resource => expectResourceAttribute(resource, 'cloud.account.id', 'example-project'),
            resource => expectResourceAttribute(resource, 'faas.name', 'example-service-gen2'),
            resource =>
              expectResourceAttribute(
                resource,
                'cloud.resource_id',
                '//run.googleapis.com/projects/example-project/locations/us-central1/services/example-service-gen2',
              ),
            resource => expectResourceAttribute(resource, 'cloud.region', 'user-set'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
    });

    it('should use dash0_gcp in place of gcp in OTEL_NODE_RESOURCE_DETECTORS', async () => {
      const appConfiguration = gcpAppConfiguration();
      appConfiguration.env!.OTEL_NODE_RESOURCE_DETECTORS = 'env,host,gcp';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'faas.name', 'example-service-gen2'),
            resource => expectResourceAttribute(resource, 'cloud.account.id', 'example-project'),
            resource => expect(resource.attributes.map(a => a.key)).to.include('host.name'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
      expect(appUnderTest.getCapturedStderr()).to.include(
        'OTEL_NODE_RESOURCE_DETECTORS names the upstream gcp resource detector; using dash0_gcp in place of the upstream GCP detector.',
      );
    });

    it('should keep the upstream gcp detector on App Engine', async () => {
      const appConfiguration = gcpAppConfiguration(FakeGcpMetadataServer.fixture('app-engine').env);
      appConfiguration.env!.OTEL_NODE_RESOURCE_DETECTORS = 'env,host,gcp';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            // dash0_gcp adds nothing on App Engine, so these come from the upstream detector. The 1.x line's upstream
            // detector does not report App Engine itself.
            resource => expectResourceAttribute(resource, 'cloud.account.id', 'example-project'),
            ...(usesSdk1x()
              ? []
              : [
                  (resource: Resource) => expectResourceAttribute(resource, 'cloud.platform', 'gcp_app_engine'),
                  (resource: Resource) => expectResourceAttribute(resource, 'faas.name', 'default'),
                ]),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
      expect(appUnderTest.getCapturedStderr()).to.not.include('dash0_gcp');
    });

    it('should add nothing with DASH0_GCP_RESOURCE_DETECTION=false', async () => {
      const appConfiguration = gcpAppConfiguration();
      appConfiguration.env!.DASH0_GCP_RESOURCE_DETECTION = 'false';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await sendHttpRequestAndFetchTraceData();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expect(resource.attributes.map(a => a.key)).to.not.include('cloud.provider'),
          ],
          [span => expectSpanAttribute(span, 'http.route', '/ohai')],
        );
      });
    });
  });

  describe('trace context propagation', () => {
    before(function () {
      // The X-Ray propagator and the tracecontext,baggage,xray default only ship with the 2.x line.
      if (!semver.satisfies(process.version, '>=18.19.0 <20.0.0 || >=20.6.0')) {
        this.skip();
      }
    });

    const traceparentTraceId = '0af7651916cd43dd8448eb211c80319c';
    const traceparentSpanId = 'b7ad6b7169203331';
    const xrayTraceId = '5759e988bd862e3fe1be46a994272793';
    const xraySpanId = '53995c3f42cd8ad8';
    const headers = {
      traceparent: `00-${traceparentTraceId}-${traceparentSpanId}-01`,
      'x-amzn-trace-id':
        'Self=1-67891234-12456789abcdef012345678;Root=1-5759e988-bd862e3fe1be46a994272793;Parent=53995c3f42cd8ad8;Sampled=1',
    };

    describe('default propagators', () => {
      let appUnderTest: ChildProcessWrapper;

      before(async () => {
        const appConfiguration = defaultAppConfiguration(appPort);
        delete appConfiguration.env!.OTEL_PROPAGATORS;
        appUnderTest = new ChildProcessWrapper(appConfiguration);
        await appUnderTest.start();
      });

      after(async () => {
        await appUnderTest.stop();
      });

      it('should continue the trace from X-Amzn-Trace-Id when traceparent is also present', async () => {
        await waitUntil(async () => {
          await sendHttpRequestAndVerifyResponse(headers);
          expectServerSpanWithParent(await collector().fetchTraces(), xrayTraceId, xraySpanId);
        });
      });
    });

    describe('OTEL_PROPAGATORS=tracecontext', () => {
      let appUnderTest: ChildProcessWrapper;

      before(async () => {
        const appConfiguration = defaultAppConfiguration(appPort);
        appConfiguration.env!.OTEL_PROPAGATORS = 'tracecontext';
        appUnderTest = new ChildProcessWrapper(appConfiguration);
        await appUnderTest.start();
      });

      after(async () => {
        await appUnderTest.stop();
      });

      it('should continue the trace from traceparent and ignore X-Amzn-Trace-Id', async () => {
        await waitUntil(async () => {
          await sendHttpRequestAndVerifyResponse(headers);
          expectServerSpanWithParent(await collector().fetchTraces(), traceparentTraceId, traceparentSpanId);
        });
      });
    });

    describe('configuration file naming xray', () => {
      let appUnderTest: ChildProcessWrapper;

      before(async () => {
        const appConfiguration = defaultAppConfiguration(appPort);
        delete appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL;
        delete appConfiguration.env!.OTEL_PROPAGATORS;
        appConfiguration.env!.OTEL_CONFIG_FILE = path.join(__dirname, 'otel-config-xray.yaml');
        appConfiguration.env!.TEST_COLLECTOR_BASE_URL = 'http://localhost:4318';
        appUnderTest = new ChildProcessWrapper(appConfiguration);
        await appUnderTest.start();
      });

      after(async () => {
        await appUnderTest.stop();
      });

      it('should continue the trace from X-Amzn-Trace-Id when traceparent is also present', async () => {
        await waitUntil(async () => {
          await sendHttpRequestAndVerifyResponse(headers);
          expectServerSpanWithParent(await collector().fetchTraces(), xrayTraceId, xraySpanId);
        });
      });

      it('should continue the trace from traceparent when X-Amzn-Trace-Id has no parent', async () => {
        await waitUntil(async () => {
          await sendHttpRequestAndVerifyResponse({
            traceparent: headers.traceparent,
            'x-amzn-trace-id': 'Root=1-5759e988-bd862e3fe1be46a994272793',
          });
          expectServerSpanWithParent(await collector().fetchTraces(), traceparentTraceId, traceparentSpanId);
        });
      });
    });
  });

  describe('sampling', () => {
    const unsampledTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const unsampledParentSpanId = '00f067aa0ba902b7';
    const sampledTraceId = '0af7651916cd43dd8448eb211c80319c';
    const sampledParentSpanId = 'b7ad6b7169203331';
    const unsampledHeaders = { traceparent: `00-${unsampledTraceId}-${unsampledParentSpanId}-00` };
    const sampledHeaders = { traceparent: `00-${sampledTraceId}-${sampledParentSpanId}-01` };

    function samplingTests(appConfiguration: () => ChildProcessWrapperOptions, recordsUnsampledParent: boolean) {
      let appUnderTest: ChildProcessWrapper;

      before(async () => {
        appUnderTest = new ChildProcessWrapper(appConfiguration());
        await appUnderTest.start();
      });

      after(async () => {
        await appUnderTest.stop();
      });

      if (recordsUnsampledParent) {
        it('should record spans when the incoming parent is not sampled', async () => {
          await waitUntil(async () => {
            await sendHttpRequestAndVerifyResponse(unsampledHeaders);
            expectServerSpanWithParent(await collector().fetchTraces(), unsampledTraceId, unsampledParentSpanId);
          });
        });
      } else {
        it('should drop spans when the incoming parent is not sampled', async () => {
          await sendHttpRequestAndVerifyResponse(unsampledHeaders);
          // Spans are exported in the order they end, so once the span of a later sampled request has arrived, a
          // span of the unsampled request would have arrived too.
          await waitUntil(async () => {
            await sendHttpRequestAndVerifyResponse(sampledHeaders);
            expectServerSpanWithParent(await collector().fetchTraces(), sampledTraceId, sampledParentSpanId);
          });
          expect(traceIds(await collector().fetchTraces())).to.not.include(unsampledTraceId);
        });
      }
    }

    describe('OTEL_TRACES_SAMPLER unset', () => {
      samplingTests(() => {
        const appConfiguration = defaultAppConfiguration(appPort);
        delete appConfiguration.env!.OTEL_TRACES_SAMPLER;
        return appConfiguration;
      }, true);
    });

    describe('OTEL_TRACES_SAMPLER=parentbased_always_on', () => {
      samplingTests(() => {
        const appConfiguration = defaultAppConfiguration(appPort);
        appConfiguration.env!.OTEL_TRACES_SAMPLER = 'parentbased_always_on';
        return appConfiguration;
      }, false);
    });

    describe('configuration file', () => {
      before(function () {
        if (usesSdk1x()) {
          this.skip();
        }
      });

      function fileAppConfiguration(configFile: string): ChildProcessWrapperOptions {
        const appConfiguration = defaultAppConfiguration(appPort);
        delete appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL;
        // Under a configuration file, OTEL_TRACES_SAMPLER does not apply; set it to verify that it is ignored.
        appConfiguration.env!.OTEL_TRACES_SAMPLER = 'always_off';
        appConfiguration.env!.OTEL_CONFIG_FILE = path.join(__dirname, configFile);
        appConfiguration.env!.TEST_COLLECTOR_BASE_URL = 'http://localhost:4318';
        return appConfiguration;
      }

      describe('without a sampler', () => {
        samplingTests(() => fileAppConfiguration('otel-config-xray.yaml'), true);
      });

      describe('with a parent_based sampler', () => {
        samplingTests(() => fileAppConfiguration('otel-config-parent-based-sampler.yaml'), false);
      });
    });

    function traceIds(traces: ExportTraceServiceRequest[]): string[] {
      return traces.flatMap(request =>
        request.resource_spans.flatMap(resourceSpans =>
          resourceSpans.scope_spans.flatMap(scopeSpans =>
            scopeSpans.spans.map(span => Buffer.from(span.trace_id).toString('hex')),
          ),
        ),
      );
    }
  });

  describe('bootstrap span', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appConfiguration.env!.DASH0_BOOTSTRAP_SPAN = 'Dash0 Test Bootstrap Span';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should create an internal span on bootstrap', async () => {
      // It is important for this test that we do not start the app in the before hook, since the beforeEach from the
      // top level suite clears the mock collector's spans, thus we would accidentally delete the bootstrap span
      // (because the top level beforeHook is executed after this suite's before hook).
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await collector().fetchTraces();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [span => expect(span.name).to.equal('Dash0 Test Bootstrap Span')],
        );
      });
    });
  });

  describe('flush on exit via signal', () => {
    let appUnderTest: ChildProcessWrapper;

    beforeEach(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appConfiguration.env!.DASH0_BOOTSTRAP_SPAN = 'Dash0 Test Bootstrap Span';
      appConfiguration.env!.DASH0_FLUSH_ON_SIGTERM_SIGINT = 'true';

      // Reset interval for sending spans back to the default of 5 seconds instead of using the 100 ms the other test
      // cases use. This gives this test case a chance to fail without the flush-on-exit mechanism.
      appConfiguration.env!.OTEL_BSP_SCHEDULE_DELAY = '300000';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
    });

    afterEach(async () => {
      await appUnderTest.stop();
    });

    it('should flush telemetry before process exit due to SIGTERM', async () => {
      await appUnderTest.start();
      await appUnderTest.stop();
      expect(appUnderTest.getExitStatus()).to.deep.equal({ code: null, signal: 'SIGTERM' });
      await waitUntil(async () => {
        const traces = await collector().fetchTraces();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [span => expect(span.name).to.equal('Dash0 Test Bootstrap Span')],
        );
      });
    });

    it('should flush telemetry before process exit due to SIGINT', async () => {
      await appUnderTest.start();
      await appUnderTest.stop('SIGINT');
      expect(appUnderTest.getExitStatus()).to.deep.equal({ code: null, signal: 'SIGINT' });
      await waitUntil(async () => {
        const traces = await collector().fetchTraces();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [span => expect(span.name).to.equal('Dash0 Test Bootstrap Span')],
        );
      });
    });
  });

  describe('flush on normal process exit (empty event loop)', () => {
    let appUnderTest: ChildProcessWrapper;

    beforeEach(async () => {
      const appConfiguration = {
        path: 'test/apps/empty-event-loop',
        label: 'app',
        useTsNode: true,
        useDistro: true,
        env: {
          ...process.env,
          DASH0_OTEL_COLLECTOR_BASE_URL: 'http://localhost:4318',
          DASH0_BOOTSTRAP_SPAN: 'Dash0 Test Bootstrap Span',
        },
      };
      appUnderTest = new ChildProcessWrapper(appConfiguration);
    });

    it('should flush telemetry before process exit due to empty event loop', async () => {
      await appUnderTest.start();
      await waitUntil(async () => {
        const traces = await collector().fetchTraces();
        expectMatchingSpan(
          traces,
          [
            resource => expectResourceAttribute(resource, 'telemetry.sdk.name', 'opentelemetry'),
            resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
            resource => expectResourceAttribute(resource, 'telemetry.distro.version', expectedDistroVersion),
          ],
          [span => expect(span.name).to.equal('Dash0 Test Bootstrap Span')],
        );
      });
    });
  });

  describe('exit code on normal process exit (empty event loop)', () => {
    [0, 1, 42].forEach(exitCode => {
      it(`should exit with process.exitCode ${exitCode}`, async () => {
        const appUnderTest = new ChildProcessWrapper({
          path: 'test/apps/exit-code',
          label: 'app',
          useTsNode: true,
          useDistro: true,
          env: {
            ...process.env,
            DASH0_OTEL_COLLECTOR_BASE_URL: 'http://localhost:4318',
            APP_EXIT_CODE: String(exitCode),
          },
        });
        await appUnderTest.start();
        await appUnderTest.waitUntilTerminated();
        expect(appUnderTest.getExitStatus()).to.deep.equal({ code: exitCode, signal: null });
      });
    });
  });

  describe('timeout for flushing telemetry', () => {
    let appUnderTest: ChildProcessWrapper;

    beforeEach(async () => {
      const appConfiguration = {
        path: 'test/apps/empty-event-loop',
        label: 'app',
        useTsNode: true,
        useDistro: true,
        env: {
          ...process.env,
          // Weird finding: When setting DASH0_OTEL_COLLECTOR_BASE_URL to any url where the host name ends in .local
          // (like http://non-reachable-dns-name.local:4318), the timeout of 500 ms for flushing telemetry is ignored
          // because the DNS lookup blocks for 5 seconds. This apparently happens on Mac as well as on Linux/in Docker.
          DASH0_OTEL_COLLECTOR_BASE_URL: 'http://non-reachable-host.url:4318',
          DASH0_BOOTSTRAP_SPAN: 'Dash0 Test Bootstrap Span',
        },
      };
      appUnderTest = new ChildProcessWrapper(appConfiguration);
    });

    it('should let process terminate after timeout', async () => {
      await appUnderTest.start();
      const startedAt = Date.now();
      await appUnderTest.waitUntilTerminated();
      const terminatedAt = Date.now();
      expect(terminatedAt - startedAt).to.be.lessThan(1000);
    });
  });

  describe('disable via DASH0_DISABLE', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      appConfiguration.env!.DASH0_DISABLE = 'true';
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should do nothing if disabled', async () => {
      await delay(1000);
      await sendHttpRequestAndVerifyResponse();
      await delay(2000);

      if (await collector().hasTelemetry()) {
        fail('The collector received telemetry data although it should not have received anything.');
      }
    });
  });

  describe('disable when export endpoint is not set', () => {
    let appUnderTest: ChildProcessWrapper;

    before(async () => {
      const appConfiguration = defaultAppConfiguration(appPort);
      delete appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL;
      appUnderTest = new ChildProcessWrapper(appConfiguration);
      await appUnderTest.start();
    });

    after(async () => {
      await appUnderTest.stop();
    });

    it('should do nothing if neither DASH0_OTEL_COLLECTOR_BASE_URL nor OTEL_CONFIG_FILE is set', async () => {
      await delay(1000);
      await sendHttpRequestAndVerifyResponse();
      await delay(2000);

      if (await collector().hasTelemetry()) {
        fail('The collector received telemetry data although it should not have received anything.');
      }
      expect(appUnderTest.getCapturedStderr()).to.include(
        '[Dash0 OpenTelemetry Distribution] Neither DASH0_OTEL_COLLECTOR_BASE_URL nor OTEL_CONFIG_FILE is set, and /etc/opentelemetry/nodejs/otel-config.yaml does not exist.',
      );
    });
  });

  describe('declarative configuration via OTEL_CONFIG_FILE', () => {
    function declarativeAppConfiguration(configFile = 'otel-config.yaml'): ChildProcessWrapperOptions {
      const appConfiguration = defaultAppConfiguration(appPort);
      delete appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL;
      appConfiguration.env!.OTEL_CONFIG_FILE = path.join(__dirname, configFile);
      appConfiguration.env!.TEST_COLLECTOR_BASE_URL = 'http://localhost:4318';
      return appConfiguration;
    }

    describe('with OpenTelemetry JS SDK 2.x or later', () => {
      before(function () {
        if (usesSdk1x()) {
          this.skip();
        }
      });

      describe('config file only', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          appUnderTest = new ChildProcessWrapper(declarativeAppConfiguration());
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should capture spans as configured in the file', async () => {
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test'),
                resource => expectResourceAttribute(resource, 'telemetry.sdk.language', 'nodejs'),
                // The distro resource is not applied under a configuration file unless the file names the
                // dash0_distribution detector, see startSdkFromConfigFile in src/2.x/init.ts.
                resource => expect(resource.attributes.map(a => a.key)).to.not.include('telemetry.distro.name'),
              ],
              [
                span => expect(span.kind).to.equal(SpanKind.SERVER, 'span kind should be server'),
                span => expectSpanAttribute(span, 'http.route', '/ohai'),
              ],
            );
          });
        });

        it('should capture metrics as configured in the file', async () => {
          await waitUntil(async () => {
            const metrics = await sendHttpRequestAndFetchMetrics();
            expectMatchingMetric(
              metrics,
              [resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test')],
              [metric => expect(metric.name).to.equal('http.server.request.duration')],
            );
          });
        });

        it('should capture logs as configured in the file', async () => {
          await waitUntil(async () => {
            const logs = await sendHttpRequestAndFetchLogRecords();
            expectMatchingLogRecord(
              logs,
              [resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test')],
              [logRecord => expect(logRecord.body).to.deep.equal({ string_value: 'log body' })],
            );
          });
        });
      });

      describe('config file naming the Dash0 resource detectors', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          const appConfiguration = declarativeAppConfiguration('otel-config-dash0-detectors.yaml');
          appConfiguration.emulateKubernetesPodUid = true;
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should apply the Dash0 resource detectors', async () => {
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
                resource => expectResourceAttribute(resource, 'k8s.pod.uid', 'f57400dc-94ce-4806-a52e-d2726f448f15'),
                resource =>
                  expectResourceAttribute(resource, 'service.name', 'dash0-app-under-test-express-typescript'),
                resource => expectResourceAttribute(resource, 'service.version', '1.0.0'),
                resource => expect(resource.attributes.map(a => a.key)).to.include('process.pid'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
        });
      });

      describe('AWS resource detection with a config file', () => {
        const ecsMetadata = new FakeEcsMetadataServer(ecsMetadataPort, 'ecs-fargate-service-task');
        let appUnderTest: ChildProcessWrapper;

        function ecsAppConfiguration(configFile: string): ChildProcessWrapperOptions {
          const appConfiguration = declarativeAppConfiguration(configFile);
          appConfiguration.env!.ECS_CONTAINER_METADATA_URI_V4 = ecsMetadata.uri;
          return appConfiguration;
        }

        before(async () => {
          await ecsMetadata.start();
        });

        after(async () => {
          await ecsMetadata.stop();
        });

        afterEach(async () => {
          await appUnderTest?.stop();
        });

        it('should add the ECS attributes without the file naming dash0_aws', async () => {
          appUnderTest = new ChildProcessWrapper(ecsAppConfiguration('otel-config.yaml'));
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test'),
                resource => expectResourceAttribute(resource, 'cloud.platform', 'aws_ecs'),
                resource => expectResourceAttribute(resource, 'aws.ecs.service.name', 'resdet-probe-svc'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
        });

        it('should use dash0_aws in place of aws, below the file attributes', async () => {
          appUnderTest = new ChildProcessWrapper(ecsAppConfiguration('otel-config-aws.yaml'));
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'cloud.platform', 'aws_ecs'),
                resource => expectResourceAttribute(resource, 'cloud.availability_zone', 'from-file'),
                resource => expect(resource.attributes.map(a => a.key)).to.include('host.name'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.include(
            'The configuration file names the upstream aws resource detector; using dash0_aws in place of its EC2, ECS and EKS detectors.',
          );
        });

        it('should drop a dash0_aws entry with DASH0_AWS_RESOURCE_DETECTION=false', async () => {
          const appConfiguration = ecsAppConfiguration('otel-config-dash0-aws.yaml');
          appConfiguration.env!.DASH0_AWS_RESOURCE_DETECTION = 'false';
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test'),
                resource => expect(resource.attributes.map(a => a.key)).to.not.include('cloud.provider'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.include(
            'The configuration file names dash0_aws, but DASH0_AWS_RESOURCE_DETECTION=false turns it off.',
          );
        });
      });

      describe('GCP resource detection with a config file', () => {
        const cloudRun = FakeGcpMetadataServer.fixture('cloud-run-service-gen2');
        // The upstream GCP detector, kept on App Engine, first checks that the server answers for instance.
        const gcpMetadata = new FakeGcpMetadataServer(gcpMetadataPort, { ...cloudRun.responses, instance: '{}' });
        let appUnderTest: ChildProcessWrapper;

        function gcpAppConfiguration(
          configFile: string,
          platformEnv: Record<string, string> = cloudRun.env,
        ): ChildProcessWrapperOptions {
          const appConfiguration = declarativeAppConfiguration(configFile);
          // The app's own variables win, e.g. PORT, which Cloud Run sets too.
          appConfiguration.env = { ...platformEnv, ...appConfiguration.env, GCE_METADATA_HOST: gcpMetadata.host };
          return appConfiguration;
        }

        before(async () => {
          await gcpMetadata.start();
        });

        after(async () => {
          await gcpMetadata.stop();
        });

        afterEach(async () => {
          await appUnderTest?.stop();
        });

        it('should add the Cloud Run attributes without the file naming dash0_gcp', async () => {
          appUnderTest = new ChildProcessWrapper(gcpAppConfiguration('otel-config.yaml'));
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test'),
                resource => expectResourceAttribute(resource, 'cloud.platform', 'gcp_cloud_run'),
                resource => expectResourceAttribute(resource, 'cloud.account.id', 'example-project'),
                resource => expectResourceAttribute(resource, 'faas.name', 'example-service-gen2'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
        });

        it('should use dash0_gcp in place of gcp, below the file attributes', async () => {
          appUnderTest = new ChildProcessWrapper(gcpAppConfiguration('otel-config-gcp.yaml'));
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'cloud.platform', 'gcp_cloud_run'),
                resource => expectResourceAttribute(resource, 'cloud.region', 'from-file'),
                resource => expect(resource.attributes.map(a => a.key)).to.include('host.name'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.include(
            'The configuration file names the upstream gcp resource detector; using dash0_gcp in place of the upstream GCP detector.',
          );
        });

        it('should run the upstream gcp detector on App Engine', async () => {
          appUnderTest = new ChildProcessWrapper(
            gcpAppConfiguration('otel-config-gcp.yaml', FakeGcpMetadataServer.fixture('app-engine').env),
          );
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'cloud.platform', 'gcp_app_engine'),
                resource => expectResourceAttribute(resource, 'faas.name', 'default'),
                resource => expectResourceAttribute(resource, 'cloud.region', 'from-file'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.not.include('dash0_gcp');
        });

        it('should drop a dash0_gcp entry with DASH0_GCP_RESOURCE_DETECTION=false', async () => {
          const appConfiguration = gcpAppConfiguration('otel-config-dash0-gcp.yaml');
          appConfiguration.env!.DASH0_GCP_RESOURCE_DETECTION = 'false';
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test'),
                resource => expect(resource.attributes.map(a => a.key)).to.not.include('cloud.provider'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.include(
            'The configuration file names dash0_gcp, but DASH0_GCP_RESOURCE_DETECTION=false turns it off.',
          );
        });
      });

      describe('config file and DASH0_OTEL_COLLECTOR_BASE_URL', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          const appConfiguration = declarativeAppConfiguration();
          // If DASH0_OTEL_COLLECTOR_BASE_URL were used, no telemetry would arrive at the collector.
          appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL = 'http://non-reachable-host.url:4318';
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should let the config file take precedence', async () => {
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [resource => expectResourceAttribute(resource, 'service.name', 'declarative-config-test')],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
        });
      });

      describe('default config file', () => {
        let appUnderTest: ChildProcessWrapper | undefined;

        before(async function () {
          // CI makes the directory writable for the runner user; elsewhere, this test is skipped.
          try {
            await access(path.dirname(defaultConfigFile), fsConstants.W_OK);
          } catch {
            this.skip();
          }
          await copyFile(path.join(__dirname, 'otel-config-default-path.yaml'), defaultConfigFile);
          const appConfiguration = defaultAppConfiguration(appPort);
          delete appConfiguration.env!.OTEL_CONFIG_FILE;
          delete appConfiguration.env!.OTEL_EXPORTER_OTLP_ENDPOINT;
          appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL = 'http://localhost:4318/';
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest?.stop();
          await rm(defaultConfigFile, { force: true });
        });

        it('should export to DASH0_OTEL_COLLECTOR_BASE_URL as configured in the default file', async () => {
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [resource => expectResourceAttribute(resource, 'service.name', 'default-config-file-test')],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
        });

        it('should not pass OTEL_CONFIG_FILE on to child processes', async () => {
          const response = await fetch(`http://localhost:${appPort}/child-env`);
          expect(await response.json()).to.deep.equal({ OTEL_CONFIG_FILE: '' });
        });
      });

      describe('config file cannot be loaded', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          const appConfiguration = declarativeAppConfiguration();
          appConfiguration.env!.OTEL_CONFIG_FILE = path.join(__dirname, 'does-not-exist.yaml');
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should keep the application running without telemetry', async () => {
          await delay(1000);
          await sendHttpRequestAndVerifyResponse();
          await delay(2000);

          if (await collector().hasTelemetry()) {
            fail('The collector received telemetry data although it should not have received anything.');
          }
          expect(appUnderTest.getCapturedStderr()).to.include(
            'Could not load OpenTelemetry configuration, SDK will not be setup',
          );
        });
      });
    });

    describe('with OpenTelemetry JS SDK 1.x', () => {
      before(function () {
        if (!usesSdk1x()) {
          this.skip();
        }
      });

      describe('config file and DASH0_OTEL_COLLECTOR_BASE_URL', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          const appConfiguration = declarativeAppConfiguration();
          appConfiguration.env!.DASH0_OTEL_COLLECTOR_BASE_URL = 'http://localhost:4318';
          appUnderTest = new ChildProcessWrapper(appConfiguration);
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should ignore the config file, warn, and use DASH0_OTEL_COLLECTOR_BASE_URL', async () => {
          await waitUntil(async () => {
            const traces = await sendHttpRequestAndFetchTraceData();
            expectMatchingSpan(
              traces,
              [
                // The distro resource is only applied on the environment variable path.
                resource => expectResourceAttribute(resource, 'telemetry.distro.name', 'dash0-nodejs'),
              ],
              [span => expectSpanAttribute(span, 'http.route', '/ohai')],
            );
          });
          expect(appUnderTest.getCapturedStderr()).to.include(
            'OTEL_CONFIG_FILE is set, but configuration files are not supported on this Node.js runtime version',
          );
        });
      });

      describe('config file only', () => {
        let appUnderTest: ChildProcessWrapper;

        before(async () => {
          appUnderTest = new ChildProcessWrapper(declarativeAppConfiguration());
          await appUnderTest.start();
        });

        after(async () => {
          await appUnderTest.stop();
        });

        it('should do nothing', async () => {
          await delay(1000);
          await sendHttpRequestAndVerifyResponse();
          await delay(2000);

          if (await collector().hasTelemetry()) {
            fail('The collector received telemetry data although it should not have received anything.');
          }
          expect(appUnderTest.getCapturedStderr()).to.include(
            'configuration files are not supported on this Node.js runtime version',
          );
          expect(appUnderTest.getCapturedStderr()).to.include('DASH0_OTEL_COLLECTOR_BASE_URL is not set.');
        });
      });
    });
  });

  // The application loads its own SDK with auto-instrumentations-node/register: sdk-node 0.2xx (build/src) and 0.3xx
  // (dist), which needs Node.js 22.15.0 or later.
  for (const [appPath, nodeJsVersionRange] of [
    ['test/apps/already-instrumented', '*'],
    ['test/apps/already-instrumented-3.x', '>=22.15.0'],
  ]) {
    describe(`disable when existing instrumentation is detected, to prevent double-instrumentation (${appPath})`, () => {
      let appUnderTest: ChildProcessWrapper;

      before(async function () {
        if (!semver.satisfies(process.version, nodeJsVersionRange)) {
          this.skip();
        }
        await runNpmCommand('ci --quiet --no-fund --no-audit', appPath);
        const appConfiguration = defaultAppConfiguration(appPort);
        appConfiguration.path = appPath;
        // Note: This will print spans to stdout in the test app, which can look a bit weird in the output of the test
        // suite. We use this to verify that the original instrumentation works.
        appConfiguration.env!.OTEL_TRACES_EXPORTER = 'console';
        appConfiguration.env!.OTEL_LOGS_EXPORTER = 'none';
        appConfiguration.env!.OTEL_METRICS_EXPORTER = 'none';
        appConfiguration.env!.NODE_OPTIONS = '--require @opentelemetry/auto-instrumentations-node/register';
        appUnderTest = new ChildProcessWrapper(appConfiguration);
        await appUnderTest.start();
      });

      after(async () => {
        // make sure the test app actually terminates
        await appUnderTest?.stop('SIGKILL');
      });

      it('should do nothing if the app is already instrumented', async () => {
        await delay(1000);
        await sendHttpRequestAndVerifyResponse();
        await delay(2000);

        if (await collector().hasTelemetry()) {
          fail('The collector received telemetry data although it should not have received anything.');
        }

        const stderr = appUnderTest.getCapturedStderr();
        expect(stderr).to.include(
          '[Dash0 OpenTelemetry Distribution] It seems this Node.js application is already instrumented, the Dash0 Node.js ' +
            'OpenTelemetry distribution has been automatically disabled to prevent double-instrumentation.',
        );

        // trigger flushing telemetry collected by the manual instrumentation (console exporter)
        appUnderTest.stop();

        await waitUntil(
          () => {
            // verify that the OTel SDK that the application itself uses has captured telemetry
            const stdout = appUnderTest.getCapturedStdout();
            expect(stdout).to.include('instrumentationScope: {');
            expect(stdout).to.include("name: '@opentelemetry/instrumentation-express',");
          },
          {
            maxAttempts: 25,
            waitBetweenRetries: 200,
          },
        );
      });
    });
  }

  function expectServerSpanWithParent(traces: ExportTraceServiceRequest[], traceId: string, parentSpanId: string) {
    expectMatchingSpan(
      traces,
      [],
      [
        span => expect(span.kind).to.equal(SpanKind.SERVER, 'span kind should be server'),
        span => expect(Buffer.from(span.trace_id).toString('hex')).to.equal(traceId),
        span => expect(Buffer.from(span.parent_span_id).toString('hex')).to.equal(parentSpanId),
      ],
    );
  }

  async function sendHttpRequestAndFetchTraceData() {
    await sendHttpRequestAndVerifyResponse();
    return collector().fetchTraces();
  }

  async function sendHttpRequestAndFetchMetrics() {
    await sendHttpRequestAndVerifyResponse();
    return collector().fetchMetrics();
  }

  async function sendHttpRequestAndFetchLogRecords() {
    await sendHttpRequestAndVerifyResponse();
    return collector().fetchLogRecords();
  }

  async function sendHttpRequestAndVerifyResponse(headers?: Record<string, string>) {
    const response = await fetch(`http://localhost:${appPort}/ohai`, {
      headers: { 'user-agent': testUserAgent, ...headers },
    });
    expect(response.status).to.equal(200);
    const responsePayload = await response.json();
    expect(responsePayload).to.deep.equal({ message: 'We make Observability easy for every developer.' });
  }
});
