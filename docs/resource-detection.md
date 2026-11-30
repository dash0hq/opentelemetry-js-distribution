# Resource detection

The distribution adds resource attributes that describe the process, the host, the container and the Kubernetes pod the application runs in.

## Detectors

Without a configuration file, the distribution uses these resource detectors:

| Detector | Attributes |
|---|---|
| Environment | Attributes from `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`. |
| Process | `process.*` attributes, such as `process.pid`, `process.runtime.name` and `process.runtime.version`. |
| Container | `container.id`. |
| Host | `host.*` attributes, such as `host.name` and `host.arch`. |
| Kubernetes pod UID | `k8s.pod.uid`, when running in Kubernetes. |
| Service name fallback | `service.name` and `service.version` from `package.json`, if no service name is set. |

In addition, the distribution always sets `telemetry.distro.name` to `dash0-nodejs` and `telemetry.distro.version` to the version of the distribution.

If `OTEL_NODE_RESOURCE_DETECTORS` is set, the environment, process, container and host detectors are replaced by the detectors it names, as documented by [auto-instrumentations-node](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-instrumentations-node#usage-auto-instrumentation).
The Kubernetes pod UID and service name fallback detectors are always added.

## Kubernetes pod UID

When the distribution detects that it runs in Kubernetes, by checking that `/etc/hosts` is managed by Kubernetes, it reads the pod UID from the cgroup information of the process (`/proc/self/mountinfo` for cgroup v1, `/proc/self/cgroup` for cgroup v2).
It sets the `k8s.pod.uid` resource attribute to the result.
Dash0 uses this attribute to associate telemetry with the Kubernetes pod.

## Service name fallback

If no service name has been set, the distribution reads the main `package.json` of the application:

* The `service.name` resource attribute is set to the value of the `name` attribute in `package.json`.
* The `service.version` resource attribute is set to the value of the `version` attribute in `package.json`.

The fallback does not apply if `OTEL_SERVICE_NAME` is set, if `OTEL_RESOURCE_ATTRIBUTES` contains `service.name`, or if `DASH0_AUTOMATIC_SERVICE_NAME=false` is set.

## Detectors in a configuration file

With a [declarative configuration file](declarative-configuration.md), only the detectors named in the file run.
The distribution's own detectors are available under these names:

* `dash0_distribution` adds the `telemetry.distro.name` and `telemetry.distro.version` resource attributes.
* `dash0_kubernetes` adds the `k8s.pod.uid` resource attribute when running in Kubernetes.
* `dash0_service_name` sets `service.name` if no other service name is configured, ignoring the `unknown_service` default.
  It uses `OTEL_SERVICE_NAME` if set, and otherwise derives `service.name` and `service.version` from the application's `package.json`, like the service name fallback does without a configuration file.
  Setting `DASH0_AUTOMATIC_SERVICE_NAME=false` turns off the `package.json` fallback.
  `OTEL_RESOURCE_ATTRIBUTES` is not consulted; reference it from the file via `attributes_list` instead.

```yaml
resource:
  detection/development:
    detectors:
      - process: {}
      - dash0_distribution: {}
      - dash0_kubernetes: {}
      - dash0_service_name: {}
```

Attributes set in the file take precedence over those from these detectors.
