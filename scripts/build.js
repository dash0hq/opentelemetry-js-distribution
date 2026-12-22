// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

'use strict';

/* global __dirname, console, process, require */

// Bundles the loader (src/index.ts) and each OpenTelemetry JS SDK line (src/<line>/init.ts) into dist/. Each line is
// its own npm root (src/<line>/package.json), so a line bundle only contains the packages of that line.

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const repoRoot = path.join(__dirname, '..');
const dist = path.join(repoRoot, 'dist');

// The minimum Node.js version each bundle has to load on. The loader runs on unsupported versions too, to log why it
// does nothing.
const targets = [
  { entry: 'src/index.ts', outfile: 'index.js', target: 'node14' },
  { entry: 'src/1.x/init.ts', outfile: '1.x/init.js', target: 'node16', line: '1.x' },
  { entry: 'src/2.x/init.ts', outfile: '2.x/init.js', target: 'node18', line: '2.x' },
];

// init.ts reads our own package.json at runtime, so that telemetry.distro.version is the published version. The path
// is the same from src/<line>/ and dist/<line>/. Other modules that require ../../package.json, like @grpc/grpc-js,
// mean their own and are bundled.
const ownPackageJsonExternal = {
  name: 'own-package-json-external',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/\.\.\/package\.json$/ }, args =>
      /\/src\/[^/]+\/init\.ts$/.test(args.importer) ? { path: args.path, external: true } : undefined,
    );
  },
};

async function main() {
  fs.rmSync(dist, { recursive: true, force: true });
  for (const { entry, outfile, target, line } of targets) {
    const result = await esbuild.build({
      absWorkingDir: repoRoot,
      entryPoints: [entry],
      outfile: path.join(dist, outfile),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target,
      // isReplacedUpstreamAwsDetector and others identify upstream classes by constructor name.
      keepNames: true,
      sourcemap: 'linked',
      sourcesContent: false,
      plugins: [ownPackageJsonExternal],
      metafile: true,
      logLevel: 'warning',
    });
    if (line) {
      checkSingleApiCopy(line, result.metafile);
    }
  }
}

/** Fails the build if a line bundle contains more than one copy of @opentelemetry/api. */
function checkSingleApiCopy(line, metafile) {
  const copies = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/^(.*node_modules\/@opentelemetry\/api)\//);
    if (match) {
      copies.add(match[1]);
    }
  }
  if (copies.size !== 1) {
    throw new Error(
      `The ${line} bundle contains ${copies.size} copies of @opentelemetry/api: ${[...copies].join(', ')}`,
    );
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
