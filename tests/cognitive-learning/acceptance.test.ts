import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const postgresUrl = process.env.AICAFE_TEST_POSTGRES_URL;
if (postgresUrl) {
  const database = new URL(postgresUrl);
  if (!["127.0.0.1", "localhost"].includes(database.hostname) || database.pathname !== "/aicafe_workforce_test") {
    throw new Error("Team 4 persistence acceptance requires the disposable loopback PostgreSQL marker.");
  }
}

describe("Team 4 recorded learning", () => {
  it("passes the recorded evaluator and shared-evidence oracle checks", () => {
    execFileSync(process.execPath, [
      "--test",
      "tests/cognitive-learning/recorded-evidence.check.cjs",
      "tests/cognitive-learning/recorded-policy.check.cjs",
      "tests/cognitive-learning/recorded-vendor.check.cjs",
      "tests/cognitive-learning/shared-knowledge-evidence.check.cjs",
    ], { stdio: "inherit" });
  });

  it.skipIf(!postgresUrl)(
    "passes native learning lifecycle through real owner HTTP, SDK transport, and business authorization",
    () => {
      execFileSync(process.execPath, [
        "tests/cognitive-learning/disposable-learning.cjs",
      ], { stdio: "inherit", timeout: 300000 });
    },
    310000,
  );
});
