// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import semver from 'semver';

import { expectManualSpanInRequestTrace } from '../util/expectManualSpanInRequestTrace';
import { runNpmCommand } from '../util/runCommand';
import waitUntil from '../util/waitUntil';
import ChildProcessWrapper, { defaultAppConfiguration } from './ChildProcessWrapper';
import { skipWhenNodeJsVersionIsSmallerThan } from './constants';
import { collector } from './rootHooks';

const appPort = 1302;

// Installs the packed distribution as a dependency of an otherwise empty project, the way the Dash0 operator installs
// it, and checks the package that users get.
describe('packaged distribution', function () {
  this.timeout(120000);

  let tmpDir: string;
  let consumerDir: string;
  let appUnderTest: ChildProcessWrapper;

  before(async function () {
    if (semver.lt(process.version, skipWhenNodeJsVersionIsSmallerThan)) {
      this.skip();
      return;
    }
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dash0-packaged-distribution-'));
    // Packs the build under test, without the prepack script that would rebuild it on this Node.js version.
    await runNpmCommand(`pack --quiet --ignore-scripts --pack-destination ${tmpDir}`, '.');
    const tarball = (await fs.readdir(tmpDir)).find(file => file.endsWith('.tgz'));
    if (!tarball) {
      throw new Error(`npm pack did not write a tarball to ${tmpDir}.`);
    }
    consumerDir = path.join(tmpDir, 'consumer');
    await fs.mkdir(consumerDir);
    await fs.writeFile(path.join(consumerDir, 'package.json'), JSON.stringify({ private: true }));
    await runNpmCommand(`install --quiet --no-fund --no-audit ${path.join(tmpDir, tarball)}`, consumerDir);

    await runNpmCommand('ci --quiet --no-fund --no-audit', 'test/apps/manual-instrumentation');
    const appConfiguration = defaultAppConfiguration(appPort);
    appConfiguration.path = 'test/apps/manual-instrumentation';
    // The Dash0 operator loads this file by path, so its location is part of the package's contract.
    appConfiguration.distroPath = path.join(consumerDir, 'node_modules/@dash0/opentelemetry/dist/src/index.js');
    appUnderTest = new ChildProcessWrapper(appConfiguration);
    await appUnderTest.start();
  });

  beforeEach(async () => {
    await collector().clear();
  });

  after(async () => {
    if (appUnderTest) {
      await appUnderTest.stop();
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('should install no dependencies', async () => {
    const installed = (await fs.readdir(path.join(consumerDir, 'node_modules'))).filter(
      entry => !entry.startsWith('.'),
    );
    expect(installed).to.deep.equal(['@dash0']);
  });

  it('should capture manual spans in the trace of the auto-instrumented request', async () => {
    await waitUntil(async () => {
      const response = await fetch(`http://localhost:${appPort}/ohai`);
      expect(response.status).to.equal(200);
      expectManualSpanInRequestTrace(await collector().fetchTraces());
    });
  });
});
