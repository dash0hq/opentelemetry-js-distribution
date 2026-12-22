// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

// The module that defines NodeSDK, in the CommonJS builds of @opentelemetry/sdk-node: build/src/sdk.js up to 0.2xx,
// dist/sdk.cjs from 0.300 on. The distribution's own copy is bundled, so it never shows up under this path.
const sdkNodeModule = /[\\/]@opentelemetry[\\/]sdk-node[\\/](build[\\/]src[\\/]sdk\.js|dist[\\/]sdk\.cjs)$/;

/**
 * Returns true if the application has already loaded @opentelemetry/sdk-node with require. An application that
 * imports it as an ES module is not detected.
 */
export function otelSdkAlreadyLoaded(cacheKeys: string[] = Object.keys(require.cache)): boolean {
  return cacheKeys.some(cacheKey => sdkNodeModule.test(cacheKey));
}
