import { describe, expect, test } from "bun:test";
import { checkDocs } from "../scripts/check-docs";

describe("docs", () => {
  test("README commands, detector descriptions, and contributor docs stay aligned", async () => {
    const result = await checkDocs();
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  }, 20000);
});
