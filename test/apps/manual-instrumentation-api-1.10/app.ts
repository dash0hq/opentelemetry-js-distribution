// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { logs, trace } from '@opentelemetry/api';
import express, { Express } from 'express';

import { sendReadyToParentProcess } from '../../util/sendToParentProcess';

const port: number = parseInt(process.env.PORT || '1302');
const app: Express = express();

const tracer = trace.getTracer('manual-instrumentation');
const logger = logs.getLogger('manual-instrumentation');

app.get('/ohai', (req, res) => {
  tracer.startActiveSpan('manual-span', span => {
    logger.emit({ body: 'manual log record', attributes: { 'log.type': 'api-1.10' } });
    res.json({ message: 'We make Observability easy for every developer.' });
    span.end();
  });
});

app.listen(port, () => {
  console.log(`listening on port ${port}`);
  sendReadyToParentProcess();
});
