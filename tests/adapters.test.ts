import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { serializeDocument } from "../src/atif/document.ts"
import { validateAtifText } from "../src/atif/validator.ts"
import { claudeCodeAdapter } from "../src/adapters/claude-code.ts"
import { codexAdapter } from "../src/adapters/codex.ts"
import { piAdapter } from "../src/adapters/pi.ts"
import { toNdjson } from "../src/util/jsonl.ts"

const root = join(import.meta.dir, "fixtures")

describe("Claude Code adapter", () => {
  test("chains multi-line assistant blocks, tool_result is_error, and subagents", async () => {
    const path = join(root, "claude-code/11111111-1111-4111-8111-111111111111.jsonl")
    const parsed = await claudeCodeAdapter.parse(path)
    expect(parsed.document.trajectories.length).toBe(2)
    const rootTraj = parsed.document.trajectories[0]
    expect(rootTraj?.record.trajectory.agent.name).toBe("claude-code")
    const agentStep = rootTraj?.steps.find((step) => step.step.source === "agent" && step.step.actions?.some((action) => action.action_id === "toolu_01A"))
    expect(agentStep?.step.metrics?.input_tokens).toBe(1150)
    expect(agentStep?.step.actions?.[0]?.canonical?.type).toBe("shell_command")
    expect(agentStep?.step.content?.some((part) => part.type === "reasoning")).toBe(true)
    const failed = rootTraj?.steps.flatMap((step) => step.step.actions ?? []).find((action) => action.action_id === "toolu_02B")
    expect(failed?.errored).toBe(true)
    const child = parsed.document.trajectories[1]
    expect(child?.record.trajectory.parent_reason).toBe("subagent")
    const validation = validateAtifText(toNdjson(serializeDocument(parsed.document)))
    expect(validation.issues).toEqual([])
  })
})

describe("Codex adapter", () => {
  test("dedupes event_msg vs response_item and tolerates a torn final line", async () => {
    const path = join(root, "codex/rollout-2026-10-30T11-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl")
    const parsed = await codexAdapter.parse(path)
    expect(parsed.warnings.some((warning) => /torn/i.test(warning))).toBe(true)
    const steps = parsed.document.trajectories[0]?.steps ?? []
    const userSteps = steps.filter((step) => step.step.source === "user")
    expect(userSteps).toHaveLength(1)
    expect(userSteps[0]?.step.content?.[0]?.text).toBe("Run the unit tests.")
    const shell = steps.flatMap((step) => step.step.actions ?? []).find((action) => action.action_id === "call_99")
    expect(shell?.canonical?.shell_command?.command).toBe("cargo test")
    expect(shell?.canonical?.shell_command?.exit_code).toBe(0)
    const metrics = steps.find((step) => step.step.metrics?.reasoning_tokens === 35)
    expect(metrics?.step.metrics?.input_tokens).toBe(2000)
    const toolStep = steps.find((step) => step.step.actions?.some((action) => action.action_id === "call_99"))
    expect(toolStep?.step.metrics?.reasoning_tokens).toBe(35)
    expect(toolStep?.step.end_time).toBe("2026-10-30T11:00:05Z")
    const finalStep = steps.find((step) => step.step.content?.some((part) => part.text === "All 4 tests passed."))
    expect(finalStep?.step.step_id).toBeGreaterThan(toolStep?.step.step_id ?? 0)
    expect(finalStep?.step.end_time).toBe("2026-10-30T11:00:06Z")
    const validation = validateAtifText(toNdjson(serializeDocument(parsed.document)))
    expect(validation.ok).toBe(true)
  })
})

describe("pi adapter", () => {
  test("maps forked trees, branch_summary, compaction, and native usage/cost", async () => {
    const path = join(root, "pi/20261030T120000_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jsonl")
    const parsed = await piAdapter.parse(path)
    expect(parsed.document.trajectories.length).toBeGreaterThanOrEqual(2)
    const fork = parsed.document.trajectories.find((bundle) => bundle.record.trajectory.parent_reason === "fork")
    expect(fork).toBeDefined()
    const trunk = parsed.document.trajectories.find((bundle) => !bundle.record.trajectory.parent_reason)
    const usageStep = trunk?.steps.find((step) => step.step.metrics?.cost_usd === 0.00033)
    expect(usageStep?.step.metrics?.input_tokens).toBe(150)
    expect(usageStep?.step.metrics?.extensions?.["io.github.mherzog4.tracekit.native_usage"]).toBeDefined()
    const hasSummary = parsed.document.trajectories.some((bundle) =>
      bundle.steps.some((step) => step.step.content?.some((part) => part.text?.includes("Abandoned rewrite"))),
    )
    expect(hasSummary).toBe(true)
    const validation = validateAtifText(toNdjson(serializeDocument(parsed.document)))
    expect(validation.issues).toEqual([])
  })
})
