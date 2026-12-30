import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

describe("detector purity", () => {
  test("detector modules do not import effect", () => {
    const dir = join(import.meta.dir, "../src/detectors")
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ts")) continue
      const text = readFileSync(join(dir, name), "utf8")
      expect(text.includes('from "effect"') || text.includes("from 'effect'") || text.includes('from "effect/')).toBe(false)
    }
  })
})
