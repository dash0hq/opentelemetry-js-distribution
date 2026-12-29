# Configuration

The distribution is configured with environment variables.
Alternatively, the OpenTelemetry SDK can be configured with a [declarative configuration file](declarative-configuration.md); this page notes which settings still apply in that case.

## Dash0-specific environment variables

| Variable | Default | Description |
|---|---|---|
| `DASH0_OTEL_COLLECTOR_BASE_URL` | none | Base URL of the collector that telemetry is sent to. |
| `DASH0_DISABLE` | `false` | Disables the distribution entirely. |
| `DASH0_AUTOMATIC_SERVICE_NAME` | `true` | Derives the service name and version from `package.json`. |
| `DASH0_AWS_RESOURCE_DETECTION` | `true` | Adds resource attributes that describe the AWS platform. |
| `DASH0_BOOTSTRAP_SPAN` | none | Emits a span with this name at startup. |
| `DASH0_DEBUG` | `false` | Prints debug log output. |
| `DASH0_DEBUG_PRINT_SPANS` | `false` | Prints all spans to `stdout`. |
| `DASH0_ENABLE_FS_INSTRUMENTATION` | `false` | Enables spans for file system access. |
| `DASH0_FLUSH_ON_EMPTY_EVENT_LOOP` | `true` | Flushes telemetry when the event loop is empty. |
| `DASH0_FLUSH_ON_SIGTERM_SIGINT` | `false` | Flushes telemetry on `SIGTERM` and `SIGINT`. |
| `DASH0_GCP_RESOURCE_DETECTION` | `true` | Adds resource attributes that describe the Google Cloud platform. |

### DASH0_OTEL_COLLECTOR_BASE_URL

The base URL of the OpenTelemetry collector that the distribution sends data to, for example `http://localhost:4318`.
The distribution appends `/v1/traces`, `/v1/metrics` and `/v1/logs` to it.

This variable is required unless a [declarative configuration file](declarative-configuration.md) is used.
Without either, the distribution does not start.
When both are set, the configuration file takes precedence, and `DASH0_OTEL_COLLECTOR_BASE_URL` sets the default for `OTEL_EXPORTER_OTLP_ENDPOINT`, without trailing slashes.
A file that references `${OTEL_EXPORTER_OTLP_ENDPOINT}` then exports to that collector.
An explicitly set `OTEL_EXPORTER_OTLP_ENDPOINT` takes precedence.

### DASH0_DISABLE

Set `DASH0_DISABLE=true` to disable the Dash0 Node.js distribution entirely.

### DASH0_AUTOMATIC_SERVICE_NAME

If no service name has been set, a service name and a service version are automatically derived from the application's main `package.json` file, if it is present:

* The `service.name` resource attribute is set to the value of the `name` attribute in `package.json`.
* The `service.version` resource attribute is set to the value of the `version` attribute in `package.json`.

This behavior is disabled in any of these cases:

* An explicit service name is set with the `OTEL_SERVICE_NAME` environment variable.
* An explicit service name is set with the `OTEL_RESOURCE_ATTRIBUTES` environment variable, using the `service.name` attribute key.
* The environment variable `DASH0_AUTOMATIC_SERVICE_NAME=false` is set.

With a configuration file, use the `dash0_service_name` resource detector instead (see [Resource detection](resource-detection.md)).

### DASH0_AWS_RESOURCE_DETECTION

On AWS, the distribution adds resource attributes that describe where the application runs: `cloud.provider`, `cloud.platform`, `cloud.region`, `cloud.availability_zone` and `cloud.account.id`, and more depending on the platform.
This is on by default, with or without a configuration file.
See [Resource detection](resource-detection.md#aws) for the attributes on each platform.

* On EC2, it reads the DMI files in `/sys/class/dmi/id` and `/run/cloud-init/instance-data.json`, and asks the instance metadata service (IMDSv2) only for what those files lack, with a timeout of one second and no retries.
  It sets `host.id` to the instance ID and `host.name` to its hostname, along with `host.type`, `host.image.id` and `cloud.resource_id`.
  With `AWS_EC2_METADATA_DISABLED=true`, it does not call IMDS.
* On ECS, it calls the task metadata endpoint and sets the `aws.ecs.*` and `container.*` attributes, `cloud.resource_id` (the container ARN), `aws.ecs.service.name` for a task that a service launched, and the `aws.log.*` attributes for a container that uses the `awslogs` log driver.
  Exports wait for this call to finish.
* On Lambda, and on Kubernetes including EKS, it adds nothing. On EKS, the Dash0 operator sets these attributes.
* Anywhere else, it adds nothing and makes no network call.

Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence.
If `OTEL_NODE_RESOURCE_DETECTORS` (with `aws` or `all`) or a configuration file (with `aws`) names the upstream AWS resource detectors, the distribution uses its own detector in place of the EC2, ECS and EKS ones, keeps the Lambda and Elastic Beanstalk ones, and logs a line saying so.

Set `DASH0_AWS_RESOURCE_DETECTION=false` to turn this off.
`OTEL_NODE_RESOURCE_DETECTORS` then turns on the upstream AWS detectors as it names them.
The variable also wins over a configuration file that names the `dash0_aws` detector: the distribution drops that entry and logs a warning.

### DASH0_BOOTSTRAP_SPAN

If set, the distribution creates a span immediately at startup, with the span name set to the value of `DASH0_BOOTSTRAP_SPAN`.

### DASH0_DEBUG

Set `DASH0_DEBUG=true` to enable additional debug log output.

### DASH0_DEBUG_PRINT_SPANS

If `DASH0_DEBUG_PRINT_SPANS=true` is set, all spans are printed to `stdout` via the [ConsoleSpanExporter](https://open-telemetry.github.io/opentelemetry-js/classes/_opentelemetry_sdk_trace_base.ConsoleSpanExporter.html).

With a configuration file, add a span processor with a `console` exporter to the file instead.

### DASH0_ENABLE_FS_INSTRUMENTATION

By default, the instrumentation `@opentelemetry/instrumentation-fs` is disabled.
Set `DASH0_ENABLE_FS_INSTRUMENTATION=true` to enable spans for file system access.

### DASH0_FLUSH_ON_EMPTY_EVENT_LOOP

By default, the distribution installs a hook that shuts down the OpenTelemetry SDK gracefully when the Node.js runtime is about to exit because the event loop is empty.
This can be disabled by setting `DASH0_FLUSH_ON_EMPTY_EVENT_LOOP=false`.
The SDK shutdown is timeboxed to 500 milliseconds.

This hook can be helpful if you care about telemetry that is produced shortly before the process exits.
Disabling it can be useful if you care about the process terminating as quickly as possible when the event loop is empty.
Unlike the handlers for `SIGTERM` and `SIGINT` (see below), this hook does not re-raise a signal.
If the SDK shutdown completes within the timeout, the Node.js runtime exits on its own afterwards.
If it times out, the distribution calls `process.exit()`.
Either way, the process exits with the exit code set in `process.exitCode`, if any.

### DASH0_FLUSH_ON_SIGTERM_SIGINT

If `DASH0_FLUSH_ON_SIGTERM_SIGINT=true` is set, the distribution installs a handler for `SIGTERM` and `SIGINT` that shuts down the OpenTelemetry SDK gracefully when one of these signals is received.
The SDK shutdown is timeboxed to 500 milliseconds.
After the SDK shutdown has completed, or after the 500 millisecond timeout, whichever happens sooner, the signal handler re-raises the signal, so the process terminates with the signal's default behavior.

This option can be helpful if you care about telemetry that is produced shortly before the process terminates.
Do not use this option if the application has its own handler for `SIGTERM` or `SIGINT`, because the distribution's handler, and in particular re-raising the signal, might interfere with the application's own signal handler.

### DASH0_GCP_RESOURCE_DETECTION

On Google Cloud, the distribution adds resource attributes that describe where the application runs: `cloud.provider`, `cloud.platform`, `cloud.region`, `cloud.account.id` (the project ID) and `cloud.resource_id`, and more depending on the platform.
This is on by default, with or without a configuration file.
See [Resource detection](resource-detection.md#google-cloud) for the attributes on each platform.

* On Compute Engine, recognized by the DMI file `/sys/class/dmi/id/product_name`, it sets `host.id` to the instance ID and `host.name` to the instance name, along with `cloud.availability_zone`, `host.type`, `host.image.name` and the `gcp.gce.*` attributes.
* On Cloud Run services, jobs and functions, recognized by their environment variables, it sets `faas.name` and `faas.instance`, plus `faas.version` for services and functions, or the `gcp.cloud_run.job.*` attributes for jobs.
  It sets no `host.*` attributes and no availability zone there.
* It asks the metadata server for the project ID and the rest, at `GCE_METADATA_HOST` if set, with one request per value, a timeout of one second for all of them, and no retries.
  Exports wait for these calls to finish.
* On Kubernetes including GKE, on Cloud Functions (1st gen), on App Engine and on Cloud Run worker pools and instances, it adds nothing. On GKE, the Dash0 operator sets these attributes.
* Anywhere else, it adds nothing and makes no network call.

Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence.
If `OTEL_NODE_RESOURCE_DETECTORS` (with `gcp` or `all`) or a configuration file (with `gcp`) names the upstream GCP resource detector, the distribution uses its own detector in its place and logs a line saying so.
On Cloud Functions (1st gen), App Engine and Cloud Run worker pools and instances, it keeps the upstream detector instead.

Set `DASH0_GCP_RESOURCE_DETECTION=false` to turn this off.
`OTEL_NODE_RESOURCE_DETECTORS` then turns on the upstream GCP detector as it names it.
The variable also wins over a configuration file that names the `dash0_gcp` detector: the distribution drops that entry and logs a warning.

## Standard OpenTelemetry environment variables

Without a configuration file, the `OTEL_*` environment variables that the upstream `NodeSDK` reads work as documented by the upstream project, for example:

* `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` for resource attributes.
* `OTEL_EXPORTER_OTLP_HEADERS` for headers, such as an authorization header, sent with every export request.
* `OTEL_TRACES_SAMPLER_ARG` for the ratio of a ratio-based sampler.
* `OTEL_NODE_RESOURCE_DETECTORS` to select resource detectors (see [Resource detection](resource-detection.md)).

The distribution also reads these variables itself:

| Variable | Default | Description |
|---|---|---|
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | Interval between metric exports, in milliseconds. |
| `OTEL_METRIC_EXPORT_TIMEOUT` | `30000` | Timeout for a metric export, in milliseconds. |
| [`OTEL_TRACES_SAMPLER`](#sampling) | `always_on` | Sampler for spans. |
| [`OTEL_PROPAGATORS`](#context-propagation) | `tracecontext,baggage,xray` | Context propagation formats. |
| [`OTEL_NODE_ENABLED_INSTRUMENTATIONS`](auto-instrumentation.md#enabling-only-specific-instrumentations) | all | Enables only the listed instrumentations. |

With a configuration file, set `interval` and `timeout` on the periodic metric reader in the file instead of `OTEL_METRIC_EXPORT_INTERVAL` and `OTEL_METRIC_EXPORT_TIMEOUT`.

### Sampling

The distribution uses the `always_on` sampler if `OTEL_TRACES_SAMPLER` is not set or is empty, so every instrumented process records all of its spans.
The OpenTelemetry SDK default, `parentbased_always_on`, lets the sampled flag of an incoming `traceparent` decide: when a caller outside your control, such as a load balancer, an API gateway or a client that samples 10% of its requests, sends a parent with the flag off, the process drops its spans.
With `always_on`, the process records its spans in that case too, so expect more spans from services behind a caller that samples.

Setting `OTEL_TRACES_SAMPLER` replaces the default; `OTEL_TRACES_SAMPLER_ARG` sets the ratio of `traceidratio` and `parentbased_traceidratio` as usual.
For example, set `OTEL_TRACES_SAMPLER=parentbased_always_on` to follow the caller's sampling decision again.

With a configuration file, configure the sampler in the file (see [Declarative configuration](declarative-configuration.md#sampler)).

### Context propagation

On Node.js 18.19.0 to 18.x and on 20.6.0 or newer, which use the OpenTelemetry JS SDK 2.x or 3.x, the distribution uses `tracecontext,baggage,xray` if `OTEL_PROPAGATORS` is not set: W3C Trace Context, W3C Baggage and AWS X-Ray (`X-Amzn-Trace-Id`).
Outgoing requests carry both `traceparent` and `X-Amzn-Trace-Id`.
If an incoming request carries a valid `X-Amzn-Trace-Id` (with `Root`, `Parent` and `Sampled`), it takes precedence over `traceparent`.
An `X-Amzn-Trace-Id` without `Parent`, as added by an AWS load balancer to requests that arrive without one, is ignored, so the trace continues from `traceparent`.

Setting `OTEL_PROPAGATORS` replaces the default.
In addition to the values supported by the OpenTelemetry SDK (`tracecontext`, `baggage`, `b3`, `b3multi`, `none`, and `jaeger` before Node.js 22.15.0), the distribution supports `xray`, `xray-lambda` and `ottrace` via [@opentelemetry/auto-configuration-propagators](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-configuration-propagators).
For example, set `OTEL_PROPAGATORS=tracecontext,baggage` to turn off X-Ray propagation.

On Node.js 16.x to 18.18.x and 20.0.0 to 20.5.x, which use the OpenTelemetry JS SDK 1.x, the distribution uses the SDK's default (`tracecontext,baggage`) and does not support `xray`.

With a configuration file, configure propagators in the file (see [Declarative configuration](declarative-configuration.md#propagators)).
