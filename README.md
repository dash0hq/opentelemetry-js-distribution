Dash0 Node.js OpenTelemetry Distribution
========================================

This is the Dash0 OpenTelemetry distribution for Node.js.
It is primarily intended to be used by the [Dash0 Kubernetes operator](https://github.com/dash0hq/dash0-operator) to
instrument Node.js workloads with OpenTelemetry.

Node.js Versions
----------------

The distribution contains three OpenTelemetry JS SDK lines and picks one at startup by Node.js version:

| Node.js version   | OpenTelemetry JS SDK | `@opentelemetry/api` |
|-------------------|----------------------|----------------------|
| 16.0.0 to 18.18.x | 1.x                  | 1.9                  |
| 18.19.0 to 18.x   | 2.x                  | 1.9                  |
| 20.0.0 to 20.5.x  | 1.x                  | 1.9                  |
| 20.6.0 to 22.14.x | 2.x                  | 1.9                  |
| 22.15.0 and later | 3.x                  | 1.10                 |

The distribution logs a warning on Node.js versions newer than those it has been tested with, but still starts.

### Using the OpenTelemetry API in your application

Spans, metrics and log records that your application creates with `@opentelemetry/api` are recorded when your
application's copy of `@opentelemetry/api` has the same or an older minor version than the one listed above for your
Node.js version.
A copy with a newer minor version ignores the distribution and records nothing, and the traces of auto-instrumented
requests do not contain your application's spans.
The distribution logs a warning to stderr when it detects this at startup.
For example, an application on `@opentelemetry/api` 1.10 needs Node.js 22.15.0 or later, or has to stay on 1.9.x.
The distribution bundles its dependencies, so `overrides` or `resolutions` in your application's `package.json` do not
change the version it uses.

Log records that your application emits through `@opentelemetry/api-logs` are recorded on all Node.js versions.
Log records emitted through `logs` from `@opentelemetry/api` 1.10 are recorded on Node.js 22.15.0 and later.

### Differences on Node.js 22.15.0 and later

The OpenTelemetry JS SDK 3.x line differs from the 2.x line in a few ways you can see:

* Attribute values that are not primitives or arrays of primitives, for example maps, are kept on spans and log
  records. The 1.x and 2.x lines drop them.
* `jaeger` in [OTEL_PROPAGATORS](#OTEL_PROPAGATORS) is not supported; the SDK logs a warning and skips it.
* A [configuration file](#declarative-configuration) that names an unknown resource detector loads with a warning; the
  2.x line rejects the file.

Configuration
-------------

### <a id="DASH0_AUTOMATIC_SERVICE_NAME">DASH0_AUTOMATIC_SERVICE_NAME</a>

If no service name has been set, a service name and a service version are automatically derived by reading the main `package.json` file
(if it is present):
* The `service.name` resource attribute will be set to the value of the `name` attribute found in the `package.json` file.
* The `service.version` resource attribute will be set to the value of the `version` attribute found in the `package.json` file.

This behavior can be disabled either
* by setting an explicit service name using the `OTEL_SERVICE_NAME` environment variable,
* by setting an explicit service name using the `OTEL_RESOURCE_ATTRIBUTES` environment variable (using the `service.name` attribute key), or
* by setting the environment variable `DASH0_AUTOMATIC_SERVICE_NAME=false`.

### <a id="DASH0_AWS_RESOURCE_DETECTION">DASH0_AWS_RESOURCE_DETECTION</a>

On AWS, the distribution adds resource attributes that describe where the application runs: `cloud.provider`,
`cloud.platform`, `cloud.region`, `cloud.availability_zone` and `cloud.account.id`, and more depending on the platform.
This is on by default, with or without a configuration file.

* On EC2, it reads the DMI files in `/sys/class/dmi/id` and `/run/cloud-init/instance-data.json`, and asks the instance
  metadata service (IMDSv2) only for what those files lack, with a timeout of one second and no retries.
  It sets `host.id` to the instance ID and `host.name` to its hostname, along with `host.type`, `host.image.id`
  and `cloud.resource_id`.
  With `AWS_EC2_METADATA_DISABLED=true`, it does not call IMDS.
* On ECS, it calls the task metadata endpoint and sets the `aws.ecs.*` and `container.*` attributes, `cloud.resource_id`
  (the container ARN), `aws.ecs.service.name` for a task that a service launched, and the `aws.log.*` attributes for a
  container that uses the `awslogs` log driver.
  Exports wait for this call to finish.
* On Lambda, and on Kubernetes including EKS, it adds nothing. On EKS, the Dash0 operator sets these attributes.
* Anywhere else, it adds nothing and makes no network call.

Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence.
If `OTEL_NODE_RESOURCE_DETECTORS` (with `aws` or `all`) or a configuration file (with `aws`) names the upstream AWS
resource detectors, the distribution uses its own detector in place of the EC2, ECS and EKS ones, keeps the Lambda and
Elastic Beanstalk ones, and logs a line saying so.

Set `DASH0_AWS_RESOURCE_DETECTION=false` to turn this off.
`OTEL_NODE_RESOURCE_DETECTORS` then turns on the upstream AWS detectors as it names them.
The variable also wins over a configuration file that names the `dash0_aws` detector: the distribution drops that entry
and logs a warning.

### <a id="DASH0_BOOTSTRAP_SPAN">DASH0_BOOTSTRAP_SPAN</a>

If set, the distribution will create a span immediately at startup with the span name set to the
value of DASH0_BOOTSTRAP_SPAN.

### <a id="DASH0_DEBUG">DASH0_DEBUG</a>

Additional debug logs can be enabled by setting `DASH0_DEBUG=true`.

### <a id="DASH0_DEBUG_PRINT_SPANS">DASH0_DEBUG_PRINT_SPANS</a>

If `DASH0_DEBUG_PRINT_SPANS=true` is set, all spans are printed to `stdout` via the
[ConsoleSpanExporter](https://open-telemetry.github.io/opentelemetry-js/classes/_opentelemetry_sdk_trace_base.ConsoleSpanExporter.html).

### <a id="DASH0_DISABLE">DASH0_DISABLE</a>

Disables the Dash0 Node.js distribution entirely.

### <a id="DASH0_ENABLE_FS_INSTRUMENTATION">DASH0_ENABLE_FS_INSTRUMENTATION</a>

By default, the instrumentation plug-in `@opentelemetry/instrumentation-fs` is disabled. Set `DASH0_ENABLE_FS_INSTRUMENTATION=true` to enable spans for file system access.


### <a id="DASH0_FLUSH_ON_SIGTERM_SIGINT">DASH0_FLUSH_ON_SIGTERM_SIGINT</a>

If `DASH0_FLUSH_ON_SIGTERM_SIGINT=true` is set, the Dash0 Node.js distribution will install a handler for SIGTERM and
SIGINT that will shutdown the OpenTelemetry SDK gracefully when one of these signals is received.
The SDK shutdown is timeboxed to 500 milliseconds.
After the SDK's shutdown has completed, or after the 500 millisecond timeout, whichever happens sooner, the signal
handler re-raises the signal, so the process terminates with the signal's default behavior.
This option can be helpful if you care about telemetry that is being produced shortly before the process terminates.
This option must not be used if the application under monitoring has its own handler for SIGTERM or SIGINT, because
Dash0's handler (and in particular re-raising the signal) might interfere with the application's own signal handler.

### <a id="DASH0_FLUSH_ON_EMPTY_EVENT_LOOP">DASH0_FLUSH_ON_EMPTY_EVENT_LOOP</a>

By default, the Dash0 Node.js distribution will install a hook that will shutdown the OpenTelemetry SDK gracefully when
the Node.js runtime is about to exit because the event loop is empty.
This can be disabled by setting `DASH0_FLUSH_ON_EMPTY_EVENT_LOOP=false`.
The SDK shutdown is timeboxed to 500 milliseconds.
This hook can be helpful if you care about telemetry that is being produced shortly before the process
exits.
Disabling it can be useful if you care about the process terminating as quickly as possible when the event loop is
empty.
In contrast to the handlers for SIGTERM/SIGINT (see above), this hook does not re-raise a signal.
If the SDK shutdown completes within the timeout, the Node.js runtime exits on its own afterwards.
If it times out, the distribution calls `process.exit()`.
Either way, the process exits with the exit code set in `process.exitCode`, if any.

### <a id="DASH0_GCP_RESOURCE_DETECTION">DASH0_GCP_RESOURCE_DETECTION</a>

On Google Cloud, the distribution adds resource attributes that describe where the application runs: `cloud.provider`,
`cloud.platform`, `cloud.region`, `cloud.account.id` (the project ID) and `cloud.resource_id`, and more depending on the
platform.
This is on by default, with or without a configuration file.

* On Compute Engine, recognized by the DMI file `/sys/class/dmi/id/product_name`, it sets `host.id` to the instance ID
  and `host.name` to the instance name, along with `cloud.availability_zone`, `host.type`, `host.image.name` and the
  `gcp.gce.*` attributes.
* On Cloud Run services, jobs and functions, recognized by their environment variables, it sets `faas.name` and
  `faas.instance`, plus `faas.version` for services and functions, or the `gcp.cloud_run.job.*` attributes for jobs.
  It sets no `host.*` attributes and no availability zone there.
* It asks the metadata server for the project ID and the rest, at `GCE_METADATA_HOST` if set, with one request per
  value, a timeout of one second for all of them, and no retries.
  Exports wait for these calls to finish.
* On Kubernetes including GKE, on Cloud Functions (1st gen), on App Engine and on Cloud Run worker pools and
  instances, it adds nothing. On GKE, the Dash0 operator sets these attributes.
* Anywhere else, it adds nothing and makes no network call.

Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence.
If `OTEL_NODE_RESOURCE_DETECTORS` (with `gcp` or `all`) or a configuration file (with `gcp`) names the upstream GCP
resource detector, the distribution uses its own detector in its place and logs a line saying so.
On Cloud Functions (1st gen), App Engine and Cloud Run worker pools and instances, it keeps the upstream detector
instead.

Set `DASH0_GCP_RESOURCE_DETECTION=false` to turn this off.
`OTEL_NODE_RESOURCE_DETECTORS` then turns on the upstream GCP detector as it names it.
The variable also wins over a configuration file that names the `dash0_gcp` detector: the distribution drops that entry
and logs a warning.

### <a id="DASH0_OTEL_COLLECTOR_BASE_URL">DASH0_OTEL_COLLECTOR_BASE_URL</a>

The base URL of the OpenTelemetry collector that the distribution will send data to, for example
`http://localhost:4318`.
The distribution appends `/v1/traces`, `/v1/metrics` and `/v1/logs` to it.

This variable is required unless a [declarative configuration file](#declarative-configuration) is used.
Without either, the distribution does not start.
When both are set, the configuration file takes precedence, and `DASH0_OTEL_COLLECTOR_BASE_URL` sets the default for
`OTEL_EXPORTER_OTLP_ENDPOINT`, without trailing slashes.
A file that references `${OTEL_EXPORTER_OTLP_ENDPOINT}` then exports to that collector.
An explicitly set `OTEL_EXPORTER_OTLP_ENDPOINT` takes precedence.

### <a id="declarative-configuration">Declarative configuration</a>

Instead of environment variables, the OpenTelemetry SDK can be configured with an OpenTelemetry
[declarative configuration file](https://opentelemetry.io/docs/languages/sdk-configuration/declarative-configuration/),
by setting `OTEL_CONFIG_FILE` to its path.
When `OTEL_CONFIG_FILE` is unset or empty and `/etc/opentelemetry/nodejs/otel-config.yaml` exists, the distribution
uses that file instead.
The distribution does not fall back to the default file when `OTEL_CONFIG_FILE` is set but names a missing file.
The file then is the complete SDK configuration: it defines the exporters, endpoints, processors, sampling and the
resource.
As the specification requires, other `OTEL_*` environment variables are ignored unless the file references them via
`${VARIABLE}` substitution.

A minimal file that exports all three signals to a collector looks like this:

```yaml
file_format: "1.0"
resource:
  attributes:
    - name: service.name
      value: ${OTEL_SERVICE_NAME:-unknown_service}
  attributes_list: ${OTEL_RESOURCE_ATTRIBUTES:-}
tracer_provider:
  processors:
    - batch:
        exporter:
          otlp_http:
            endpoint: http://localhost:4318/v1/traces
meter_provider:
  readers:
    - periodic:
        exporter:
          otlp_http:
            endpoint: http://localhost:4318/v1/metrics
logger_provider:
  processors:
    - batch:
        exporter:
          otlp_http:
            endpoint: http://localhost:4318/v1/logs
```

Declarative configuration requires Node.js 18.19.0 or later, excluding 20.0.0 to 20.5.1.
On older Node.js versions, the configuration file is ignored, and the distribution falls back to
`DASH0_OTEL_COLLECTOR_BASE_URL`; if that is not set either, the distribution does not start.
A warning is logged when the ignored file was set via `OTEL_CONFIG_FILE`, but not for the default file.

If the file cannot be loaded, an error is logged and the application keeps running without telemetry.

The distribution's own resource detectors can be enabled in the file by name, alongside the upstream `host`,
`process` and `service` detectors:

```yaml
resource:
  detection/development:
    detectors:
      - process: {}
      - dash0_distribution: {}
      - dash0_kubernetes: {}
      - dash0_service_name: {}
```

* `dash0_aws` adds the AWS resource attributes described in
  [DASH0_AWS_RESOURCE_DETECTION](#DASH0_AWS_RESOURCE_DETECTION).
  It runs whether or not the file names it, unless `DASH0_AWS_RESOURCE_DETECTION=false` is set.
* `dash0_distribution` adds the `telemetry.distro.name` and `telemetry.distro.version` resource attributes.
* `dash0_gcp` adds the Google Cloud resource attributes described in
  [DASH0_GCP_RESOURCE_DETECTION](#DASH0_GCP_RESOURCE_DETECTION).
  It runs whether or not the file names it, unless `DASH0_GCP_RESOURCE_DETECTION=false` is set.
* `dash0_kubernetes` adds the `k8s.pod.uid` resource attribute when running in Kubernetes.
* `dash0_service_name` sets `service.name` if no other service name is configured, ignoring the `unknown_service`
  default.
  It uses `OTEL_SERVICE_NAME` if set, and otherwise derives `service.name` and `service.version` from the
  application's `package.json`, like [DASH0_AUTOMATIC_SERVICE_NAME](#DASH0_AUTOMATIC_SERVICE_NAME) does without a
  configuration file.
  Setting `DASH0_AUTOMATIC_SERVICE_NAME=false` turns off the `package.json` fallback.
  `OTEL_RESOURCE_ATTRIBUTES` is not consulted; reference it from the file via `attributes_list` instead.

Attributes set in the file take precedence over those from these detectors.

In addition to the propagators the OpenTelemetry SDK supports, the file can name `xray`, in `composite` or in
`composite_list`.
Unlike in `OTEL_PROPAGATORS`, `xray-lambda` and `ottrace` are not supported in a file; naming them makes the file fail
to load.
Propagators are applied in the order the file lists them, so the following matches the distribution's default without a
configuration file (see [OTEL_PROPAGATORS](#OTEL_PROPAGATORS)):

```yaml
propagator:
  composite:
    - tracecontext:
    - baggage:
    - xray:
```

When the file declares a `tracer_provider` without a `sampler`, the distribution uses `always_on`, as it does without a
configuration file (see [OTEL_TRACES_SAMPLER](#OTEL_TRACES_SAMPLER)).
A sampler that the file declares takes precedence; the following restores the OpenTelemetry SDK default:

```yaml
tracer_provider:
  sampler:
    parent_based:
      root:
        always_on:
```

Because the file defines the whole SDK, the following do not apply when a configuration file is used:
* [DASH0_AUTOMATIC_SERVICE_NAME](#DASH0_AUTOMATIC_SERVICE_NAME): use the `dash0_service_name` detector, or set
  `service.name` in the file.
* [DASH0_DEBUG_PRINT_SPANS](#DASH0_DEBUG_PRINT_SPANS): add a span processor with a `console` exporter to the file
  instead.
* `OTEL_METRIC_EXPORT_INTERVAL` and `OTEL_METRIC_EXPORT_TIMEOUT`: set `interval` and `timeout` on the periodic metric
  reader in the file instead.
* [OTEL_TRACES_SAMPLER](#OTEL_TRACES_SAMPLER) and `OTEL_TRACES_SAMPLER_ARG`: set `tracer_provider.sampler` in the file
  instead.

These continue to work as described above:
[DASH0_AWS_RESOURCE_DETECTION](#DASH0_AWS_RESOURCE_DETECTION), [DASH0_BOOTSTRAP_SPAN](#DASH0_BOOTSTRAP_SPAN),
[DASH0_DEBUG](#DASH0_DEBUG), [DASH0_DISABLE](#DASH0_DISABLE),
[DASH0_ENABLE_FS_INSTRUMENTATION](#DASH0_ENABLE_FS_INSTRUMENTATION),
[DASH0_FLUSH_ON_SIGTERM_SIGINT](#DASH0_FLUSH_ON_SIGTERM_SIGINT),
[DASH0_FLUSH_ON_EMPTY_EVENT_LOOP](#DASH0_FLUSH_ON_EMPTY_EVENT_LOOP),
[DASH0_GCP_RESOURCE_DETECTION](#DASH0_GCP_RESOURCE_DETECTION), and
[enabling only specific instrumentations](#enabling-only-specific-instrumentations).

### <a id="OTEL_TRACES_SAMPLER">OTEL_TRACES_SAMPLER</a>

The distribution uses the `always_on` sampler if `OTEL_TRACES_SAMPLER` is not set or is empty, so every instrumented
process records all of its spans.
The OpenTelemetry SDK default, `parentbased_always_on`, lets the sampled flag of an incoming `traceparent` decide: when a
caller outside your control, such as a load balancer, an API gateway or a client that samples 10% of its requests, sends
a parent with the flag off, the process drops its spans.
With `always_on`, the process records its spans in that case too, so expect more spans from services behind a caller
that samples.

Setting `OTEL_TRACES_SAMPLER` replaces the default; `OTEL_TRACES_SAMPLER_ARG` sets the ratio of `traceidratio` and
`parentbased_traceidratio` as usual.
For example, set `OTEL_TRACES_SAMPLER=parentbased_always_on` to follow the caller's sampling decision again.

### <a id="OTEL_PROPAGATORS">OTEL_PROPAGATORS</a>

On Node.js 18.19.0 to 18.x and on 20.6.0 or newer (the versions that use OpenTelemetry JS SDK 2.x or 3.x), the
distribution uses `tracecontext,baggage,xray` if `OTEL_PROPAGATORS` is not set: W3C Trace Context, W3C Baggage and AWS X-Ray
(`X-Amzn-Trace-Id`).
Outgoing requests carry both `traceparent` and `X-Amzn-Trace-Id`.
If an incoming request carries a valid `X-Amzn-Trace-Id` (with `Root`, `Parent` and `Sampled`), it takes precedence over
`traceparent`.
An `X-Amzn-Trace-Id` without `Parent`, as added by an AWS load balancer to requests that arrive without one, is
ignored, so the trace continues from `traceparent`.

Setting `OTEL_PROPAGATORS` replaces the default.
In addition to the values supported by the OpenTelemetry SDK (`tracecontext`, `baggage`, `b3`, `b3multi`, `none`, and
`jaeger` before Node.js 22.15.0), the distribution supports `xray`, `xray-lambda` and `ottrace` via
[@opentelemetry/auto-configuration-propagators](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-configuration-propagators).
For example, set `OTEL_PROPAGATORS=tracecontext,baggage` to turn off X-Ray propagation.

On Node.js 16.x to 18.18.x and 20.0.0 to 20.5.x (the versions that use OpenTelemetry JS SDK 1.x), the distribution
uses the SDK's default (`tracecontext,baggage`) and does not support `xray`.

### Enabling only specific instrumentations

By default, all
[supported instrumentations](#https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/metapackages/auto-instrumentations-node/README.md#supported-instrumentations)
are enabled (with the exception of `@opentelemetry/instrumentation-fs`), but you can use the environment variable
`OTEL_NODE_ENABLED_INSTRUMENTATIONS` to enable only certain instrumentations by providing a comma-separated list of the
instrumentation package names without the `@opentelemetry/instrumentation-` prefix.

For example, to enable only
[@opentelemetry/instrumentation-http](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-instrumentation-http)
and [@opentelemetry/instrumentation-nestjs-core](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/plugins/node/opentelemetry-instrumentation-nestjs-core)
instrumentations, set `OTEL_NODE_ENABLED_INSTRUMENTATIONS="http,nestjs-core"`.

See https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/metapackages/auto-instrumentations-node/README.md#usage-auto-instrumentation for more information.
