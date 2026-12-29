// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

/**
 * Replaces the given export of sdk-node's create-from-config module with a wrapped version. startNodeSDK looks these
 * functions up on that module at call time, so this has to happen before startNodeSDK is called.
 *
 * The module is loaded with a static deep import so that esbuild bundles it as the same module instance that
 * startNodeSDK uses. This relies on the tsc build layout of sdk-node <= 0.222 (build/src/create-from-config.js), whose
 * package.json has no exports map.
 *
 * Returns an error message if the module or the function could not be found, or if the function does not take the
 * expected number of parameters (by default one, the configuration section), in which case nothing is patched.
 */
export function patchCreateFromConfigExport<F extends (...args: any[]) => any>(
  exportName: string,
  wrap: (original: F) => F,
  expectedParameterCount = 1,
): string | undefined {
  const moduleName = '@opentelemetry/sdk-node/build/src/create-from-config';
  let module: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    module = require('@opentelemetry/sdk-node/build/src/create-from-config');
  } catch (e) {
    return `cannot load ${moduleName}: ${e}`;
  }
  const original = module?.[exportName];
  if (typeof original !== 'function') {
    return `${moduleName} does not export a ${exportName} function`;
  }
  // Newer sdk-node versions take a component registry first. Wrapping one of those would hand the registry to the
  // wrapper in place of the parameter it expects and silently drop the file's own section.
  if (original.length !== expectedParameterCount) {
    return `${moduleName} exports a ${exportName} that takes ${original.length} parameters, expected ${expectedParameterCount}`;
  }
  const wrapped = wrap(original);
  try {
    module[exportName] = wrapped;
  } catch (e) {
    // e.g. a getter-only export, which throws in strict mode.
    return `cannot replace ${exportName} in ${moduleName}: ${e}`;
  }
  if (module[exportName] !== wrapped) {
    return `cannot replace ${exportName} in ${moduleName}, the export is read-only`;
  }
  return undefined;
}
