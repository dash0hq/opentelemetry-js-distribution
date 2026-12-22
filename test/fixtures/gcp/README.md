# GCP resource detection fixtures

Copied from `distributions/gcp-resource-detection/fixtures/` in the private `dash0hq/oss-internal` repository.

Don't edit these files. Change the fixtures in `oss-internal` and copy them again. To check for drift, diff this
directory against the original.

`src/util/gcp/fixtures_test.ts` runs every scenario against the detection function, except `opt-out`: the distribution
reads the variable where it adds the detector, not in the detection function.

## Layout of a scenario

```
<scenario>/
  expected.json          exact attributes the detector adds; {} means none
  env.json               the platform variables that are set; every other one is unset
  root/                  the filesystem the detector reads, relative to /
  metadata.json          how the fake metadata server behaves, when the detector should reach it
```

A file missing from `root/` is missing on the machine.

`metadata.json` lists paths relative to `/computeMetadata/v1/`:

- `responses`: a `GET` of a listed path returns 200 with that body and the header `Metadata-Flavor: Google`.
- `errors`, optional: a `GET` of a listed path returns that status.
- `flavor`, optional: when `false`, no response carries the `Metadata-Flavor` header.
- Any other path returns 404, as does a request with a query string. A request without `Metadata-Flavor: Google`
  returns 403.

`{ "timeout": true }` means the server accepts the connection and never answers. Without `metadata.json`, the detector
must not call the metadata server, and the test fails on any request to it.
