import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const appDirectory = fileURLToPath(new URL("../", import.meta.url));

function runPuller(puller: string, scenario: string) {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      "./test/fixtures/puller-failures.ts",
      "src/main.ts",
      `--puller=${puller}`,
    ],
    {
      cwd: appDirectory,
      env: { PULLER_FAILURE_SCENARIO: scenario },
      encoding: "utf8",
      timeout: 15_000,
    }
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);

  const events = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((log) => typeof log.event === "string");

  return {
    status: result.status,
    events,
    output: result.stdout + result.stderr,
  };
}

test("CLI retries a calendar outage twice and exits 1 when it persists", () => {
  const { status, events, output } = runPuller(
    "enrollment-timeframe",
    "calendar-unavailable"
  );
  assert.equal(status, 1, output);
  assert.deepEqual(
    events
      .filter(({ event }) => event === "attempt.failed")
      .map(({ attempt, code }) => [attempt, code]),
    [
      [1, "HTTP_503"],
      [2, "HTTP_503"],
      [3, "HTTP_503"],
    ]
  );
  assert.deepEqual(
    events
      .filter(({ event }) => event === "run.retrying")
      .map(({ delayMs }) => delayMs),
    [1000, 2000]
  );
  assert.equal(events.at(-1)?.event, "run.failed");
  assert.equal(events.at(-1)?.retryable, true);
  assert.ok(!events.some(({ event }) => event === "run.completed"));
});

test("CLI completes after the calendar feed recovers", () => {
  const { status, events, output } = runPuller(
    "enrollment-timeframe",
    "calendar-recovers"
  );
  assert.equal(status, 0, output);
  assert.deepEqual(
    events.map(({ event }) => event),
    [
      "run.started",
      "attempt.started",
      "attempt.failed",
      "run.retrying",
      "attempt.started",
      "run.completed",
    ]
  );
});

test("CLI reports a database outage during setup without starting a pull", () => {
  const { status, events, output } = runPuller(
    "courses",
    "mongo-unavailable-at-setup"
  );
  assert.equal(status, 1, output);
  assert.deepEqual(
    events.map(({ event }) => event),
    ["run.started", "run.failed"]
  );
  const failure = events.at(-1);
  assert.equal(failure?.stage, "setup");
  assert.equal(failure?.type, "database");
  assert.equal(failure?.code, "MongooseServerSelectionError");
  assert.equal(failure?.retryable, true);
});

for (const { puller, scenario, code, type, message } of [
  {
    puller: "enrollment-timeframe",
    scenario: "calendar-forbidden",
    code: "HTTP_403",
    type: "upstream",
  },
  {
    puller: "terms-nearby",
    scenario: "sis-partial-terms",
    code: "HTTP_401",
    type: "upstream",
  },
  {
    puller: "terms-nearby",
    scenario: "sis-missing-field",
    code: "MISSING_REQUIRED_FIELD",
    type: "validation",
    message: "Missing required term field: academicCareerCode",
  },
]) {
  test(`CLI stops on ${scenario} without retrying or applying unsafe writes`, () => {
    const { status, events, output } = runPuller(puller, scenario);
    assert.equal(status, 1, output);
    assert.deepEqual(
      events.map(({ event }) => event),
      ["run.started", "attempt.started", "attempt.failed", "run.failed"]
    );
    const failure = events.at(-1);
    assert.equal(failure?.stage, "execution");
    assert.equal(failure?.code, code);
    assert.equal(failure?.type, type);
    if (message) assert.equal(failure?.message, message);
    assert.equal(failure?.retryable, false);
  });
}
