// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { getNumberFromEnv } from '@opentelemetry/core';

/** Returns the BatchSpanProcessor options set via OTEL_BSP_* environment variables, as NodeSDK reads them. */
export function batchSpanProcessorOptionsFromEnvironment() {
  return withoutUndefined({
    scheduledDelayMillis: positiveNumberFromEnvironment('OTEL_BSP_SCHEDULE_DELAY'),
    exportTimeoutMillis: positiveNumberFromEnvironment('OTEL_BSP_EXPORT_TIMEOUT'),
    maxQueueSize: positiveNumberFromEnvironment('OTEL_BSP_MAX_QUEUE_SIZE'),
    maxExportBatchSize: positiveNumberFromEnvironment('OTEL_BSP_MAX_EXPORT_BATCH_SIZE'),
  });
}

/** Returns the BatchLogRecordProcessor options set via OTEL_BLRP_* environment variables, as NodeSDK reads them. */
export function batchLogRecordProcessorOptionsFromEnvironment() {
  return withoutUndefined({
    scheduledDelayMillis: positiveNumberFromEnvironment('OTEL_BLRP_SCHEDULE_DELAY'),
    exportTimeoutMillis: positiveNumberFromEnvironment('OTEL_BLRP_EXPORT_TIMEOUT'),
    maxQueueSize: positiveNumberFromEnvironment('OTEL_BLRP_MAX_QUEUE_SIZE'),
    maxExportBatchSize: positiveNumberFromEnvironment('OTEL_BLRP_MAX_EXPORT_BATCH_SIZE'),
  });
}

/** Returns the value of the environment variable as a number, or undefined unless it is a number greater than 0. */
export function positiveNumberFromEnvironment(name: string): number | undefined {
  const value = getNumberFromEnv(name);
  return value != null && value > 0 ? value : undefined;
}

function withoutUndefined<T extends object>(options: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as any;
}
