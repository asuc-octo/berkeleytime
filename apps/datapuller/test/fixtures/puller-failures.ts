import mongoose from "mongoose";
import assert from "node:assert/strict";
import { mock } from "node:test";

import { TermModel } from "@repo/common/models";

Object.assign(process.env, {
  MONGODB_URI: "mongodb://fake.invalid/berkeleytime",
  SIS_CLASS_APP_ID: "fake",
  SIS_CLASS_APP_KEY: "fake",
  SIS_COURSE_APP_ID: "fake",
  SIS_COURSE_APP_KEY: "fake",
  SIS_TERM_APP_ID: "fake",
  SIS_TERM_APP_KEY: "fake",
  AWS_DATABASE: "fake",
  AWS_S3_OUTPUT: "s3://fake/",
  AWS_REGION_NAME: "us-west-2",
  AWS_WORKGROUP: "fake",
  BACKEND_URL: "https://fake.invalid",
  SEMANTIC_SEARCH_URL: "https://fake.invalid",
  SMTP_HOST: "",
});

const scenario = process.env.PULLER_FAILURE_SCENARIO;
let requests = 0;

mock.method(mongoose, "connect", async () => {
  if (scenario === "mongo-unavailable-at-setup") {
    throw new mongoose.Error.MongooseServerSelectionError(
      "Fake database outage"
    );
  }
  return mongoose;
});

globalThis.fetch = async (input) => {
  requests++;
  const url = new URL(String(input));

  switch (scenario) {
    case "calendar-unavailable":
    case "calendar-recovers":
    case "calendar-forbidden":
      assert.equal(url.hostname, "calendar.google.com");
      if (scenario === "calendar-forbidden") {
        return new Response(null, { status: 403 });
      }
      if (scenario === "calendar-recovers" && requests > 1) {
        return new Response("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR");
      }
      return new Response(null, { status: 503 });
    case "sis-missing-field":
      return Response.json({ response: { terms: [{}] } });
    case "sis-partial-terms":
      if (requests === 1) {
        return Response.json({
          response: {
            terms: [
              {
                academicCareer: { code: "UGRD" },
                temporalPosition: "Past",
                id: "2265",
                name: "2026 Summer",
                academicYear: "2026",
                beginDate: "2026-05-26",
                endDate: "2026-08-14",
              },
            ],
          },
        });
      }
      return new Response(null, { status: 401 });
    default:
      throw new Error(`Unexpected failure scenario: ${scenario}`);
  }
};

TermModel.bulkWrite = async () => {
  assert.fail("An incomplete term response must not be written");
};
