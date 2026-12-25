// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import { initFileForNodeJsVersion, sdk1xInitFile, sdk2xInitFile, sdk3xInitFile } from './versionMapping';

describe('version mapping', () => {
  const cases: [string, string | undefined][] = [
    ['v14.21.3', undefined],
    ['v16.20.2', sdk1xInitFile],
    ['v18.18.2', sdk1xInitFile],
    ['v18.19.0', sdk2xInitFile],
    ['v20.5.1', sdk1xInitFile],
    ['v20.6.0', sdk2xInitFile],
    ['v22.14.0', sdk2xInitFile],
    ['v22.15.0', sdk3xInitFile],
    ['v23.0.0', sdk3xInitFile],
    ['v24.18.0', sdk3xInitFile],
    ['v26.0.0', sdk3xInitFile],
  ];
  for (const [version, initFile] of cases) {
    it(`maps Node.js ${version} to ${initFile ?? 'no SDK line'}`, () => {
      expect(initFileForNodeJsVersion(version)).to.equal(initFile);
    });
  }
});
