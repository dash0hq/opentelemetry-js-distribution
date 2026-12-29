// SPDX-FileCopyrightText: Copyright 2024 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

'use strict';

/* global module, process, require */

const semver = require('semver');

// Runs the unit tests of every SDK line whose packages support this Node.js version.
function sdkLines() {
  const lines = [];
  if (semver.lt(process.version, '18.19.0')) {
    lines.push('1.x');
  } else {
    lines.push('2.x');
  }
  if (semver.gte(process.version, '22.15.0')) {
    lines.push('3.x');
  }
  return lines;
}

module.exports = {
  extension: ['ts'],
  ignore: ['src/**/node_modules/**'],
  recursive: true,
  require: ['ts-node/register'],
  spec: [...sdkLines().map(line => `src/${line}/**/*test.ts`), 'src/*test.ts', 'src/util/**/*test.ts'],
};
