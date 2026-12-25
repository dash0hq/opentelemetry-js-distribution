// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.join(__dirname, '..', '..');
const stagingRoot = path.join(repoRoot, 'test', 'integration', '.distro');

/**
 * The path the test apps load the distribution from with --require. By default this is the bundled build from dist/,
 * installed under a node_modules directory. ts-node would recompile it on every start otherwise. Set
 * DISTRO_UNDER_TEST=src to test the sources instead.
 */
export const distroPath = process.env.DISTRO_UNDER_TEST
  ? path.resolve(repoRoot, process.env.DISTRO_UNDER_TEST)
  : path.join(stagingRoot, 'node_modules', '@dash0', 'opentelemetry');

/** Installs dist/ and package.json at distroPath, unless DISTRO_UNDER_TEST is set. */
export function stageDistro() {
  if (process.env.DISTRO_UNDER_TEST) {
    return;
  }
  const dist = path.join(repoRoot, 'dist');
  if (!fs.existsSync(path.join(dist, 'src', 'index.js'))) {
    throw new Error(`There is no build in ${dist}, run npm run build first.`);
  }
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  copyDirectory(dist, path.join(distroPath, 'dist'));
  fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(distroPath, 'package.json'));
}

// fs.cpSync is missing on Node.js 14, which runs the minimum version check.
function copyDirectory(source: string, target: string) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}
