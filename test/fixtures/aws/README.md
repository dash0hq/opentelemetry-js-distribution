# AWS resource detection fixtures

Copied from `distributions/aws-resource-detection/fixtures/` in the private `dash0hq/oss-internal` repository, commit
`678ef6600ece26a882b2655f69db6a465fe1b1be`.

Don't edit these files. Change the fixtures in `oss-internal` and copy them again.

`src/util/aws/fixtures_test.ts` runs every scenario against the detection function.

## Layout of a scenario

```
<scenario>/
  expected.json          exact attributes the detector adds; {} means none
  env.json               the environment variables that are set; every other one is unset
  root/                  the filesystem the detector reads, relative to /
  ecs-metadata-v4/       ECS only
    container.json       body of GET ${ECS_CONTAINER_METADATA_URI_V4}
    task.json            body of GET ${ECS_CONTAINER_METADATA_URI_V4}/task
    behavior.json        in place of both when the endpoint fails: an error status or a timeout
  imds.json              EC2 only: the IMDS answers by path, or a timeout
```

A file missing from `root/` is missing on the machine. Without `imds.json` or `ecs-metadata-v4/`, the detector must not
call that endpoint, and the test fails on any request to it.
