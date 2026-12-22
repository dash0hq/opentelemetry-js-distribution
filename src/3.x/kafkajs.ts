// SPDX-FileCopyrightText: Copyright 2024 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { KafkaJsInstrumentation } from '@opentelemetry/instrumentation-kafkajs';

export const kafkaJsInstrumentation = new KafkaJsInstrumentation();

// Lets the kafkajs integration test app reach this instance, which the bundle does not export.
(globalThis as any)[Symbol.for('dash0.opentelemetry.kafkajs-instrumentation')] = kafkaJsInstrumentation;
