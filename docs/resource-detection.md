# Resource detection

The distribution adds resource attributes that describe the process, the host, the container, the Kubernetes pod and the AWS or Google Cloud platform the application runs in.

## Detectors

Without a configuration file, the distribution uses these resource detectors:

| Detector | Attributes |
|---|---|
| Environment | Attributes from `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`. |
| Process | `process.*` attributes, such as `process.pid`, `process.runtime.name` and `process.runtime.version`. |
| Container | `container.id`. |
| Host | `host.*` attributes, such as `host.name` and `host.arch`. |
| AWS | `cloud.*` attributes, `host.*` attributes on EC2, and `aws.ecs.*`, `container.*` and `aws.log.*` attributes on ECS (see [AWS](#aws)). |
| Google Cloud | `cloud.*` attributes, `host.*` and `gcp.gce.*` attributes on Compute Engine, and `faas.*` and `gcp.cloud_run.job.*` attributes on Cloud Run (see [Google Cloud](#google-cloud)). |
| Kubernetes pod UID | `k8s.pod.uid`, when running in Kubernetes. |
| Service name fallback | `service.name` and `service.version` from `package.json`, if no service name is set. |

In addition, the distribution always sets `telemetry.distro.name` to `dash0-nodejs` and `telemetry.distro.version` to the version of the distribution.

If `OTEL_NODE_RESOURCE_DETECTORS` is set, the environment, process, container and host detectors are replaced by the detectors it names, as documented by [auto-instrumentations-node](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-instrumentations-node#usage-auto-instrumentation).
The AWS, Google Cloud, Kubernetes pod UID and service name fallback detectors are always added.
Unless `DASH0_AWS_RESOURCE_DETECTION=false` is set, the upstream EC2, ECS and EKS detectors are left out of `aws` and `all`, and the distribution logs a line saying so.
The upstream Lambda and Elastic Beanstalk detectors stay.
On Elastic Beanstalk, the AWS detector runs after the Beanstalk detector, so `cloud.platform` is `aws_ec2`, and the Beanstalk `service.*` attributes stay.
Unless `DASH0_GCP_RESOURCE_DETECTION=false` is set, the upstream GCP detector is left out of `gcp` and `all`, and the distribution logs a line saying so.
On Cloud Functions (1st gen), App Engine and Cloud Run worker pools and instances, the upstream GCP detector stays.

## AWS

The AWS detector decides where it runs from local files and environment variables only, and checks in this order:

1. **Kubernetes**: `/etc/hosts` starts with the kubelet's `# Kubernetes-managed hosts file` header, or `KUBERNETES_SERVICE_HOST` is set.
   The detector adds nothing, because the Dash0 operator sets the AWS attributes on EKS.
2. **Lambda**: `AWS_LAMBDA_FUNCTION_NAME` is set.
   The detector adds nothing.
3. **ECS**: `ECS_CONTAINER_METADATA_URI_V4` is set.
   The detector calls the task metadata endpoint.
4. **EC2**: the DMI file `/sys/class/dmi/id/sys_vendor` is `Amazon EC2`, or, on older Xen instance types, `Xen` with a `bios_version` ending in `.amazon` or a `/sys/hypervisor/uuid` starting with `ec2`.
   The detector reads the DMI files and `/run/cloud-init/instance-data.json`, and asks IMDSv2 only for what those files lack.

Anywhere else, the detector adds nothing and makes no network call.
Each lookup gives up after one second, without retries.

| Attribute | EC2 | ECS |
|---|---|---|
| `cloud.provider` | `aws` | `aws` |
| `cloud.platform` | `aws_ec2` | `aws_ecs` |
| `cloud.region`, `cloud.availability_zone`, `cloud.account.id` | yes | yes |
| `cloud.resource_id` | The instance ARN | The container ARN |
| `host.id`, `host.type` | The instance ID and type | The container instance's, on ECS on EC2 only |
| `host.image.id` | yes | no |
| `host.name` | The instance's hostname, also in a container | no |
| `aws.ecs.cluster.arn`, `aws.ecs.container.arn`, `aws.ecs.launchtype`, `aws.ecs.task.arn`, `aws.ecs.task.family`, `aws.ecs.task.id`, `aws.ecs.task.revision` | no | yes |
| `aws.ecs.service.name` | no | For a task that a service launched |
| `container.id`, `container.name`, `container.image.id`, `container.image.name`, `container.image.tags` | no | yes |
| `aws.log.group.names`, `aws.log.group.arns`, `aws.log.stream.names`, `aws.log.stream.arns` | no | With the `awslogs` log driver |

In a container on EC2, `/run/cloud-init` is usually not visible, so the region, availability zone, account and hostname come from IMDS.
If IMDS does not answer, for example from a bridge-mode container at a hop limit of 1, only the attributes from the DMI files are set.
With `AWS_EC2_METADATA_DISABLED=true`, the detector does not call IMDS.

On ECS, exports wait for the task metadata call to finish.

The AWS detector runs after the host detector, so `host.id` is the instance ID rather than the machine ID.
Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence over it.
Set `DASH0_AWS_RESOURCE_DETECTION=false` to turn it off, even when a configuration file names `dash0_aws`.

## Google Cloud

The Google Cloud detector decides where it runs from local files and environment variables only, and checks in this order:

1. **Kubernetes**: `/etc/hosts` starts with the kubelet's `# Kubernetes-managed hosts file` header, or `KUBERNETES_SERVICE_HOST` is set.
   The detector adds nothing, because the Dash0 operator sets the Google Cloud attributes on GKE.
2. **Cloud Functions (1st gen), App Engine, Cloud Run worker pools and instances**: `FUNCTION_TARGET` is set and `K_CONFIGURATION` is not, or `GAE_SERVICE` is set, or `CLOUD_RUN_WORKER_POOL` or `CLOUD_RUN_INSTANCE` is set.
   The detector adds nothing.
3. **Cloud Run job**: `CLOUD_RUN_JOB` is set.
4. **Cloud Run service**: `K_SERVICE` and `K_CONFIGURATION` are set. This includes Cloud Run functions.
5. **Compute Engine**: the DMI file `/sys/class/dmi/id/product_name` starts with `Google`.

Anywhere else, the detector adds nothing and makes no network call.
On Cloud Run and Compute Engine, it asks the metadata server for the project ID and the rest, at `GCE_METADATA_HOST` if set, and otherwise at `169.254.169.254`.
It sends one request per value, all at once, gives up on all of them after one second, and does not retry.
Exports wait for these calls to finish.

| Attribute | Compute Engine | Cloud Run service or function | Cloud Run job |
|---|---|---|---|
| `cloud.provider` | `gcp` | `gcp` | `gcp` |
| `cloud.platform` | `gcp_compute_engine` | `gcp_cloud_run` | `gcp_cloud_run` |
| `cloud.account.id` | The project ID | The project ID | The project ID |
| `cloud.region` | yes | yes | yes |
| `cloud.availability_zone` | yes | no | no |
| `cloud.resource_id` | `//compute.googleapis.com/projects/<project>/zones/<zone>/instances/<name>` | `//run.googleapis.com/projects/<project>/locations/<region>/services/<service>` | `//run.googleapis.com/projects/<project>/locations/<region>/jobs/<job>` |
| `host.id`, `host.name`, `host.type`, `host.image.name` | The instance ID, name, machine type and image | no | no |
| `gcp.gce.instance.name`, `gcp.gce.instance.hostname` | yes | no | no |
| `gcp.gce.instance_group_manager.name` and `.zone` or `.region` | For an instance in a managed instance group | no | no |
| `faas.name` | no | `K_SERVICE` | `CLOUD_RUN_JOB` |
| `faas.version` | no | `K_REVISION` | no |
| `faas.instance` | no | The instance ID | The instance ID |
| `gcp.cloud_run.job.execution`, `gcp.cloud_run.job.task_index` | no | no | `CLOUD_RUN_EXECUTION` and `CLOUD_RUN_TASK_INDEX` |

On Cloud Run, the DMI files can look like Compute Engine's, so the Cloud Run checks come first, and the detector never sets `host.*` attributes there.
In a container on Compute Engine, the metadata server answers as it does on the host, so the attributes describe the VM.
If the metadata server does not answer, the detector still sets `cloud.provider` and `cloud.platform`, on Cloud Run also the attributes from environment variables, and any value that did arrive.

The Google Cloud detector runs after the host detector, so `host.id` is the instance ID rather than the machine ID.
Attributes set with `OTEL_RESOURCE_ATTRIBUTES`, or in a configuration file, take precedence over it.
Set `DASH0_GCP_RESOURCE_DETECTION=false` to turn it off, even when a configuration file names `dash0_gcp`.

## Kubernetes pod UID

When the distribution detects that it runs in Kubernetes, by checking that `/etc/hosts` is managed by Kubernetes, it reads the pod UID from the cgroup information of the process (`/proc/self/mountinfo` for cgroup v1, `/proc/self/cgroup` for cgroup v2).
It sets the `k8s.pod.uid` resource attribute to the result.
Dash0 uses this attribute to associate telemetry with the Kubernetes pod.

## Service name fallback

If no service name has been set, the distribution reads the main `package.json` of the application:

* The `service.name` resource attribute is set to the value of the `name` attribute in `package.json`.
* The `service.version` resource attribute is set to the value of the `version` attribute in `package.json`.

The fallback does not apply if `OTEL_SERVICE_NAME` is set, if `OTEL_RESOURCE_ATTRIBUTES` contains `service.name`, or if `DASH0_AUTOMATIC_SERVICE_NAME=false` is set.
A process that then has no name reports the SDK's `unknown_service` name.

## How the service name is chosen

Without a configuration file, the first of these that is set gives the `service.name`:

1. `OTEL_SERVICE_NAME`.
2. `service.name` in `OTEL_RESOURCE_ATTRIBUTES`.
3. The [service name fallback](#service-name-fallback).

With a configuration file that reads `OTEL_RESOURCE_ATTRIBUTES` through `attributes_list`, the first two swap places.
Attributes set in the file take precedence over every detector, including the `service` detector that reads `OTEL_SERVICE_NAME`.

## Detectors in a configuration file

With a [declarative configuration file](declarative-configuration.md), only the detectors named in the file run, plus `dash0_aws` unless `DASH0_AWS_RESOURCE_DETECTION=false` is set, and `dash0_gcp` unless `DASH0_GCP_RESOURCE_DETECTION=false` is set.
The file can name the upstream `host`, `process` and `service` detectors, and the distribution's own:

| Detector | Attributes |
|---|---|
| `host` | `host.*` and `os.*` attributes. |
| `process` | `process.*` attributes. |
| `service` | `service.instance.id`, and `service.name` from `OTEL_SERVICE_NAME`. |
| `dash0_aws` | The [AWS](#aws) attributes. Runs without being named, unless `DASH0_AWS_RESOURCE_DETECTION=false` is set. |
| `dash0_distribution` | `telemetry.distro.name` and `telemetry.distro.version`. |
| `dash0_gcp` | The [Google Cloud](#google-cloud) attributes. Runs without being named, unless `DASH0_GCP_RESOURCE_DETECTION=false` is set. |
| `dash0_kubernetes` | `k8s.pod.uid`, when running in Kubernetes. |
| `dash0_service_name` | `service.name`, if no other service name is configured, ignoring the `unknown_service` default. |

`dash0_service_name` uses `OTEL_SERVICE_NAME` if set, and otherwise derives `service.name` and `service.version` from the application's `package.json`, like the service name fallback does without a configuration file.
Setting `DASH0_AUTOMATIC_SERVICE_NAME=false` turns off the `package.json` fallback.
`OTEL_RESOURCE_ATTRIBUTES` is not consulted; reference it from the file via `attributes_list` instead.

Other detectors, such as `container`, are not available in a configuration file.
A file that names the upstream `aws` detector gets `dash0_aws` in place of its EC2, ECS and EKS detectors, and keeps its Lambda and Elastic Beanstalk detectors.
A file that names the upstream `gcp` detector gets `dash0_gcp` in its place, except on Cloud Functions (1st gen), App Engine and Cloud Run worker pools and instances, where it runs the upstream GCP detector.

```yaml
resource:
  detection/development:
    detectors:
      - host: {}
      - process: {}
      - service: {}
      - dash0_distribution: {}
      - dash0_service_name: {}
      - dash0_kubernetes: {}
  attributes_list: ${OTEL_RESOURCE_ATTRIBUTES:-}
```

Attributes set in the file take precedence over those from these detectors.

A file that names all six detectors reports these attributes differently from the distribution without a configuration file:

| Attributes | Without a configuration file | With the six detectors |
|---|---|---|
| `os.*` | no | yes |
| `service.instance.id` | no | yes |
| `container.id` | yes | no |

## Your own attributes

Add attributes with `OTEL_RESOURCE_ATTRIBUTES`, as comma-separated `key=value` pairs.
A configuration file reads it only through `attributes_list`, as in the example above.
