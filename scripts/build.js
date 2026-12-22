// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

'use strict';

/* global __dirname, console, process, require */

// Bundles the loader (src/index.ts) and each OpenTelemetry JS SDK line (src/<line>/init.ts) into dist/src/. Each line
// is its own npm root (src/<line>/package.json), so a line bundle only contains the packages of that line.

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const repoRoot = path.join(__dirname, '..');
const dist = path.join(repoRoot, 'dist');
// The Dash0 operator loads the distribution by the path dist/src/index.js, not through the main field.
const outputRoot = path.join(dist, 'src');

// The minimum Node.js version each bundle has to load on. The loader runs on unsupported versions too, to log why it
// does nothing.
const targets = [
  { entry: 'src/index.ts', outfile: 'index.js', target: 'node14' },
  { entry: 'src/1.x/init.ts', outfile: '1.x/init.js', target: 'node16', line: '1.x' },
  { entry: 'src/2.x/init.ts', outfile: '2.x/init.js', target: 'node18', line: '2.x' },
  { entry: 'src/3.x/init.ts', outfile: '3.x/init.js', target: 'node22', line: '3.x' },
];

// init.ts reads our own package.json at runtime, so that telemetry.distro.version is the published version. It is one
// level further up from dist/src/<line>/ than from src/<line>/. Other modules that require ../../package.json, like
// @grpc/grpc-js, mean their own and are bundled.
const ownPackageJsonExternal = {
  name: 'own-package-json-external',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/\.\.\/package\.json$/ }, args =>
      /\/src\/[^/]+\/init\.ts$/.test(args.importer) ? { path: '../../../package.json', external: true } : undefined,
    );
  },
};

// Resolves import statements like require calls, so that packages with conditional exports contribute their CommonJS
// build, as they do when Node.js loads the distribution with require. Their ESM builds use import.meta.url, which has
// no value in a CommonJS bundle.
const resolveAsRequire = {
  name: 'resolve-as-require',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, async args => {
      if (args.kind !== 'import-statement' || args.pluginData?.resolveAsRequire) {
        return undefined;
      }
      const result = await build.resolve(args.path, {
        kind: 'require-call',
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: { resolveAsRequire: true },
      });
      return result.errors.length > 0 ? undefined : result;
    });
  },
};

async function main() {
  fs.rmSync(dist, { recursive: true, force: true });
  for (const { entry, outfile, target, line } of targets) {
    const result = await esbuild.build({
      absWorkingDir: repoRoot,
      entryPoints: [entry],
      outfile: path.join(outputRoot, outfile),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target,
      // Resolve packages as Node.js does for require: without esbuild's default module condition and module field.
      conditions: [],
      mainFields: ['main'],
      // isReplacedUpstreamAwsDetector and others identify upstream classes by constructor name.
      keepNames: true,
      sourcemap: 'linked',
      sourcesContent: false,
      plugins: [ownPackageJsonExternal, resolveAsRequire],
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
