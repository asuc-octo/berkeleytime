import assert from "node:assert/strict";
import { test } from "node:test";
import { Logger } from "tslog";

import type { HttpResponse } from "@repo/sis-api/courses";

import { fetchPaginatedData } from "../src/lib/api/sis-api";
import { classifyError, errorDetails } from "../src/shared/errors";

test("classifies failures using original status/codes, including native fetch causes", () => {
  const cases: [unknown, string, string, boolean][] = [
    [new Response(null, { status: 503 }), "upstream", "HTTP_503", true],
    [{ response: { status: 401 } }, "upstream", "HTTP_401", false],
    [{ status: 429 }, "upstream", "HTTP_429", true],
    [{ status: 501 }, "upstream", "HTTP_501", false],
    [
      new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
      "network",
      "ECONNRESET",
      true,
    ],
    [{ name: "MongoNetworkError" }, "database", "MongoNetworkError", true],
    [{ name: "MongoServerError", code: 11000 }, "database", "11000", false],
    [
      {
        name: "MongoServerError",
        code: 91,
        errorLabels: ["RetryableWriteError"],
      },
      "database",
      "91",
      true,
    ],
    [new SyntaxError("invalid response"), "validation", "SyntaxError", false],
    [new Error("unrecognized failure"), "unknown", "Error", false],
    [
      {
        name: "ThrottlingException",
        $retryable: { throttling: true },
        $metadata: { httpStatusCode: 400 },
      },
      "upstream",
      "ThrottlingException",
      true,
    ],
  ];
  for (const [original, type, code, retryable] of cases) {
    const failure = classifyError(original);
    assert.equal(failure.type, type);
    assert.equal(failure.code, code);
    assert.equal(failure.retryable, retryable);
    assert.equal(failure.cause, original);
  }
});

test("a permanent failure takes precedence in a mixed SIS batch", () => {
  const failure = classifyError(
    Object.assign(
      new AggregateError([
        new Response(null, { status: 503 }),
        new Response(null, { status: 401 }),
      ]),
      { status: 503 }
    )
  );
  assert.equal(failure.code, "HTTP_401");
  assert.equal(failure.retryable, false);
});

test("a circular cause can still be logged and classified", () => {
  const outer = new Error("read failed");
  outer.cause = new Error("upstream failed", { cause: outer });
  const failure = errorDetails(outer);
  assert.equal(failure.message, "read failed");
  assert.equal(failure.stack, outer.stack);
  assert.ok(!("cause" in failure));
  assert.equal(failure.retryable, false);
});

test("SIS retries a temporary page failure and accepts 404 as the end", async () => {
  const calls = new Map<string, number>();
  const api = {
    async get(params: Record<string, string>) {
      const page = params["page-number"];
      calls.set(page, (calls.get(page) ?? 0) + 1);
      if (page !== "1") throw new Response(null, { status: 404 });
      if (calls.get(page) === 1) throw new Response(null, { status: 503 });
      return Response.json([7]) as HttpResponse<number[]>;
    },
  };
  const records = await fetchPaginatedData(
    new Logger({ minLevel: 7 }),
    api,
    null,
    "get",
    {},
    (rows) => rows,
    () => true,
    (row) => row
  );
  assert.deepEqual(records, [7]);
  assert.equal(calls.get("1"), 2);
  assert.equal(calls.get("2"), 1);
});
