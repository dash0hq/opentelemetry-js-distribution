// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { expect } from 'chai';

import {
  batchLogRecordProcessorOptionsFromEnvironment,
  batchSpanProcessorOptionsFromEnvironment,
} from './batchOptions';

describe('batch processor options', () => {
  const names = ['OTEL_BSP_SCHEDULE_DELAY', 'OTEL_BSP_MAX_QUEUE_SIZE', 'OTEL_BLRP_EXPORT_TIMEOUT'];
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
    names.forEach(name => delete process.env[name]);
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('returns no options when nothing is set', () => {
    expect(batchSpanProcessorOptionsFromEnvironment()).to.deep.equal({});
    expect(batchLogRecordProcessorOptionsFromEnvironment()).to.deep.equal({});
  });

  it('reads the OTEL_BSP_* variables', () => {
    process.env.OTEL_BSP_SCHEDULE_DELAY = '20';
    process.env.OTEL_BSP_MAX_QUEUE_SIZE = '100';
    expect(batchSpanProcessorOptionsFromEnvironment()).to.deep.equal({ scheduledDelayMillis: 20, maxQueueSize: 100 });
  });

  it('reads the OTEL_BLRP_* variables', () => {
    process.env.OTEL_BLRP_EXPORT_TIMEOUT = '500';
    expect(batchLogRecordProcessorOptionsFromEnvironment()).to.deep.equal({ exportTimeoutMillis: 500 });
  });

  it('ignores values that are not numbers greater than 0', () => {
    process.env.OTEL_BSP_SCHEDULE_DELAY = '0';
    process.env.OTEL_BSP_MAX_QUEUE_SIZE = 'many';
    expect(batchSpanProcessorOptionsFromEnvironment()).to.deep.equal({});
  });
});
