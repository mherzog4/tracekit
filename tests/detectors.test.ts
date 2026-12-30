import { describe, expect, test } from "bun:test"
import { analyzeDocument, DETECTOR_IDS } from "../src/detectors/index.ts"
import type { DetectorDocument, DetectorTrajectory } from "../src/detectors/types.ts"

function traj(partial: Partial<DetectorTrajectory> & { trajectory_id: string; steps: DetectorTrajectory["steps"] }): DetectorTrajectory {
  return { ...partial }
}

describe("failure-mode detectors", () => {
  test("exports all 8 detector ids", () => {
    expect(DETECTOR_IDS).toHaveLength(8)
  })

  test("shell_retry_loop", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [1, 2, 3].map((n) => ({
            step_id: n,
            source: "agent" as const,
            text: "",
            compaction: false,
            actions: [
              {
                action_id: `a${n}`,
                name: "Bash",
                output_text: "error",
                errored: true,
                canonical_type: "shell_command",
                command: "npm test",
                exit_code: 1,
              },
            ],
          })),
        }),
      ],
    }
    const findings = analyzeDocument(doc).findings.filter((finding) => finding.detector === "shell_retry_loop")
    expect(findings.length).toBe(1)
  })

  test("edit_thrash", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [1, 2, 3, 4].map((n) => ({
            step_id: n,
            source: "agent" as const,
            text: "",
            compaction: false,
            actions: [
              {
                action_id: `e${n}`,
                name: "Edit",
                output_text: "ok",
                errored: false,
                canonical_type: "file_write",
                path: "src/auth.py",
              },
            ],
          })),
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "edit_thrash")).toBe(true)
  })

  test("context_rot_post_compaction", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [
            { step_id: 1, source: "system", text: "summary", compaction: true, compaction_summary: "summary", actions: [] },
            {
              step_id: 2,
              source: "agent",
              text: "Let me start over and re-read the file.",
              compaction: false,
              actions: [
                { action_id: "r1", name: "Read", output_text: "a", errored: false, canonical_type: "file_read", path: "src/a.ts" },
              ],
            },
            {
              step_id: 3,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                { action_id: "r2", name: "Read", output_text: "a", errored: false, canonical_type: "file_read", path: "src/a.ts" },
              ],
            },
          ],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "context_rot_post_compaction")).toBe(true)
  })

  test("hallucinated_path_or_tool", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [
            {
              step_id: 1,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                {
                  action_id: "r1",
                  name: "Read",
                  output_text: "No such file or directory: /tmp/missing.py",
                  errored: true,
                  canonical_type: "file_read",
                  path: "/tmp/missing.py",
                },
              ],
            },
          ],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "hallucinated_path_or_tool")).toBe(true)
  })

  test("verification_skip", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [
            {
              step_id: 1,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                { action_id: "w1", name: "Write", output_text: "ok", errored: false, canonical_type: "file_write", path: "src/a.ts" },
              ],
            },
            { step_id: 2, source: "agent", text: "Done, the bug is fixed.", compaction: false, actions: [] },
          ],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "verification_skip")).toBe(true)
  })

  test("token_burn_no_progress", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          steps: [1, 2, 3, 4].map((n) => ({
            step_id: n,
            source: "agent" as const,
            text: "thinking",
            compaction: false,
            input_tokens: 4000,
            output_tokens: 200,
            actions: [
              {
                action_id: `s${n}`,
                name: "Bash",
                output_text: "fail",
                errored: true,
                canonical_type: "shell_command",
                command: "false",
                exit_code: 1,
              },
            ],
          })),
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "token_burn_no_progress")).toBe(true)
  })

  test("subagent_orphan", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "parent",
          steps: [
            {
              step_id: 1,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                {
                  action_id: "task1",
                  name: "Task",
                  output_text: "",
                  errored: false,
                  canonical_type: "subagent",
                },
              ],
            },
          ],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "subagent_orphan")).toBe(true)
  })

  test("pi forks are not treated as orphan subagents", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({ trajectory_id: "root", steps: [{ step_id: 1, source: "user", text: "hi", compaction: false, actions: [] }] }),
        traj({
          trajectory_id: "root#fork-1",
          parent_trajectory_id: "root",
          parent_reason: "fork",
          status: "completed",
          steps: [{ step_id: 1, source: "user", text: "alt", compaction: false, actions: [] }],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "subagent_orphan")).toBe(false)
  })

  test("human_bailout", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t",
          status: "cancelled",
          steps: [{ step_id: 1, source: "user", text: "stop, I'll do it myself", compaction: false, actions: [] }],
        }),
      ],
    }
    expect(analyzeDocument(doc).findings.some((finding) => finding.detector === "human_bailout")).toBe(true)
  })

  test("clusters findings by detector and key", () => {
    const doc: DetectorDocument = {
      trajectories: [
        traj({
          trajectory_id: "t1",
          steps: [
            {
              step_id: 1,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                { action_id: "r1", name: "Read", output_text: "ENOENT missing", errored: true, path: "a.ts" },
              ],
            },
          ],
        }),
        traj({
          trajectory_id: "t2",
          steps: [
            {
              step_id: 1,
              source: "agent",
              text: "",
              compaction: false,
              actions: [
                { action_id: "r2", name: "Read", output_text: "ENOENT missing", errored: true, path: "a.ts" },
              ],
            },
          ],
        }),
      ],
    }
    const { clusters } = analyzeDocument(doc)
    const cluster = clusters.find((item) => item.detector === "hallucinated_path_or_tool")
    expect(cluster?.count).toBe(2)
  })
})
