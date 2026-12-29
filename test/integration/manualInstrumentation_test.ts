// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';
import semver from 'semver';

import { expectLogRecordAttribute } from '../util/expectAttribute';
import {
  expectManualSpanInRequestTrace,
  expectRequestTraceWithoutManualSpan,
} from '../util/expectManualSpanInRequestTrace';
import { expectMatchingLogRecord } from '../util/expectMatchingLogRecord';
import { runNpmCommand } from '../util/runCommand';
import waitUntil from '../util/waitUntil';
import ChildProcessWrapper, { defaultAppConfiguration } from './ChildProcessWrapper';
import { skipWhenNodeJsVersionIsSmallerThan } from './constants';
import { collector } from './rootHooks';
import { initFileForNodeJsVersion, sdk3xInitFile } from '../../src/versionMapping';

const appPort = 1302;
const apiVersionWarning = 'which ignores the OpenTelemetry SDK that the distribution registered with';
const usesSdk3x = initFileForNodeJsVersion(process.version) === sdk3xInitFile;

// Applications that create spans and log records with their own copy of @opentelemetry/api.
describe('manual instrumentation', () => {
  before(function () {
    if (semver.lt(process.version, skipWhenNodeJsVersionIsSmallerThan)) {
      this.skip();
    }
  });

  beforeEach(async () => {
    await collector().clear();
  });

  describe('application on @opentelemetry/api 1.9', () => {
    const appUnderTest = startApp('test/apps/manual-instrumentation');

    it('should capture manual spans in the trace of the auto-instrumented request', async () => {
      await waitUntil(async () => {
        await sendRequest();
        expectManualSpanInRequestTrace(await collector().fetchTraces());
      });
    });

    it('should not warn about the @opentelemetry/api version', () => {
      expect(appUnderTest.getCapturedStderr()).to.not.include(apiVersionWarning);
    });

    after(() => appUnderTest.stop());
  });

  // Only the 3.x line registers the global API with 1.10, which an application on 1.10 requires.
  describe('application on @opentelemetry/api 1.10, SDK line on @opentelemetry/api 1.9', () => {
    before(function () {
      if (usesSdk3x) {
        this.skip();
      }
    });

    const appUnderTest = startApp('test/apps/manual-instrumentation-api-1.10');

    it('should warn about the @opentelemetry/api version', () => {
      expect(appUnderTest.getCapturedStderr()).to.include(
        'The application uses @opentelemetry/api 1.10.0, which ignores the OpenTelemetry SDK that the distribution ' +
          'registered with @opentelemetry/api 1.9.0',
      );
    });

    // The manual span ends before the server span, so it would be exported no later than the server span.
    it('should not capture manual spans', async () => {
      await waitUntil(async () => {
        await sendRequest();
        expectRequestTraceWithoutManualSpan(await collector().fetchTraces());
      });
    });

    after(() => appUnderTest.stop());
  });

  describe('application on @opentelemetry/api 1.10, SDK line on @opentelemetry/api 1.10', () => {
    before(function () {
      if (!usesSdk3x) {
        this.skip();
      }
    });

    const appUnderTest = startApp('test/apps/manual-instrumentation-api-1.10');

    it('should not warn about the @opentelemetry/api version', () => {
      expect(appUnderTest.getCapturedStderr()).to.not.include(apiVersionWarning);
    });

    it('should capture manual spans in the trace of the auto-instrumented request', async () => {
      await waitUntil(async () => {
        await sendRequest();
        expectManualSpanInRequestTrace(await collector().fetchTraces());
      });
    });

    it('should capture log records emitted through the logs API', async () => {
      await waitUntil(async () => {
        await sendRequest();
        expectMatchingLogRecord(
          await collector().fetchLogRecords(),
          [],
          [
            logRecord => expect(logRecord.body).to.deep.equal({ string_value: 'manual log record' }),
            logRecord => expectLogRecordAttribute(logRecord, 'log.type', 'api-1.10'),
          ],
        );
      });
    });

    after(() => appUnderTest.stop());
  });
});

/** Installs and starts the app in a before hook of the enclosing suite. */
function startApp(path: string): ChildProcessWrapper {
  const appConfiguration = defaultAppConfiguration(appPort);
  appConfiguration.path = path;
  const appUnderTest = new ChildProcessWrapper(appConfiguration);
  before(async function () {
    this.timeout(60000);
    await runNpmCommand('ci --quiet --no-fund --no-audit', path);
    await appUnderTest.start();
  });
  return appUnderTest;
}

async function sendRequest() {
  const response = await fetch(`http://localhost:${appPort}/ohai`);
  expect(response.status).to.equal(200);
}
