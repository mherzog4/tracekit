import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { openSqlite } from "../src/store/sqlite";

export async function writeOpencodeV1Db(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const db = await openSqlite(path);
  try {
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        parent_id TEXT,
        slug TEXT NOT NULL,
        directory TEXT NOT NULL,
        title TEXT NOT NULL,
        version TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);
    insertSession(db, {
      id: "ses_oc_v1",
      parent: null,
      title: "v1 sqlite",
      created: 1793354500000,
    });
    insertSession(db, {
      id: "ses_oc_v1_child",
      parent: "ses_oc_v1",
      title: "v1 child",
      created: 1793354505000,
    });
    insertMessage(db, "msg_v1_user", "ses_oc_v1", 1793354501000, {
      role: "user",
      time: { created: 1793354501000 },
      agent: "build",
      model: { providerID: "anthropic", modelID: "claude-sonnet-4-5" },
    });
    insertPart(db, "prt_v1_user", "msg_v1_user", "ses_oc_v1", 1793354501000, {
      type: "text",
      text: "Run the sqlite v1 path",
    });
    insertMessage(db, "msg_v1_asst", "ses_oc_v1", 1793354502000, {
      role: "assistant",
      time: { created: 1793354502000, completed: 1793354504000 },
      parentID: "msg_v1_user",
      modelID: "claude-sonnet-4-5",
      providerID: "anthropic",
      mode: "build",
      agent: "build",
      path: { cwd: "/tmp/demo-app", root: "/tmp/demo-app" },
      cost: 0.002,
      tokens: { input: 300, output: 20, reasoning: 4, cache: { read: 8, write: 0 } },
      finish: "stop",
    });
    insertPart(db, "prt_v1_edit", "msg_v1_asst", "ses_oc_v1", 1793354502500, {
      type: "tool",
      callID: "call_v1_edit",
      tool: "edit",
      state: {
        status: "completed",
        input: { filePath: "src/auth.py", oldString: "a", newString: "b" },
        output: "ok",
        title: "Edit",
        metadata: {},
        time: { start: 1793354502500, end: 1793354503000 },
      },
    });
    insertPart(db, "prt_v1_task", "msg_v1_asst", "ses_oc_v1", 1793354503200, {
      type: "tool",
      callID: "call_v1_task",
      tool: "task",
      state: {
        status: "completed",
        input: { prompt: "help", description: "helper" },
        output: "ses_oc_v1_child done",
        title: "Task",
        metadata: { sessionId: "ses_oc_v1_child" },
        time: { start: 1793354503200, end: 1793354503800 },
      },
    });
    insertMessage(db, "msg_v1_child_user", "ses_oc_v1_child", 1793354506000, {
      role: "user",
      time: { created: 1793354506000 },
      agent: "general",
      model: { providerID: "anthropic", modelID: "claude-sonnet-4-5" },
    });
    insertPart(db, "prt_v1_child_user", "msg_v1_child_user", "ses_oc_v1_child", 1793354506000, {
      type: "text",
      text: "help",
    });
    insertMessage(db, "msg_v1_child_asst", "ses_oc_v1_child", 1793354507000, {
      role: "assistant",
      time: { created: 1793354507000, completed: 1793354508000 },
      parentID: "msg_v1_child_user",
      modelID: "claude-sonnet-4-5",
      providerID: "anthropic",
      mode: "general",
      agent: "general",
      path: { cwd: "/tmp/demo-app", root: "/tmp/demo-app" },
      cost: 0,
      tokens: { input: 40, output: 6, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
    });
    insertPart(db, "prt_v1_child_text", "msg_v1_child_asst", "ses_oc_v1_child", 1793354507500, {
      type: "text",
      text: "child finished",
    });
  } finally {
    db.close();
  }
}

export async function deleteOpencodeV2Session(path: string, sessionId: string): Promise<void> {
  const db = await openSqlite(path);
  try {
    db.prepare("DELETE FROM session_message WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM session_v2 WHERE id = ?").run(sessionId);
  } finally {
    db.close();
  }
}

export async function writeOpencodeV2Db(path: string, extraRootId?: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const db = await openSqlite(path);
  try {
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        parent_id TEXT,
        slug TEXT NOT NULL,
        directory TEXT NOT NULL,
        title TEXT,
        version TEXT NOT NULL,
        cost REAL NOT NULL DEFAULT 0,
        tokens_input INTEGER NOT NULL DEFAULT 0,
        tokens_output INTEGER NOT NULL DEFAULT 0,
        tokens_reasoning INTEGER NOT NULL DEFAULT 0,
        tokens_cache_read INTEGER NOT NULL DEFAULT 0,
        tokens_cache_write INTEGER NOT NULL DEFAULT 0,
        agent TEXT,
        model TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);
    db.prepare(
      `INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, cost, agent, model, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "ses_oc_v2",
      "proj_demo",
      null,
      "v2",
      "/tmp/demo-app",
      "v2 sqlite",
      "2.0.12",
      0.0033,
      "build",
      JSON.stringify({ id: "claude-sonnet-4-5", providerID: "anthropic" }),
      1793354600000,
      1793354610000,
    );
    const insert = db.prepare(
      `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    if (extraRootId) {
      db.prepare(
        `INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, cost, agent, model, time_created, time_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        extraRootId,
        "proj_demo",
        null,
        extraRootId,
        "/tmp/demo-app",
        extraRootId,
        "2.0.12",
        0,
        "build",
        JSON.stringify({ id: "claude-sonnet-4-5", providerID: "anthropic" }),
        1793354620000,
        1793354621000,
      );
      insert.run(
        `msg_${extraRootId}`,
        extraRootId,
        "user",
        1,
        1793354620000,
        1793354620000,
        JSON.stringify({ time: { created: 1793354620000 }, text: "second root session" }),
      );
    }
    insert.run(
      "msg_v2_user",
      "ses_oc_v2",
      "user",
      1,
      1793354601000,
      1793354601000,
      JSON.stringify({ time: { created: 1793354601000 }, text: "Patch add() in v2" }),
    );
    insert.run(
      "msg_v2_asst",
      "ses_oc_v2",
      "assistant",
      2,
      1793354602000,
      1793354608000,
      JSON.stringify({
        time: { created: 1793354602000, completed: 1793354608000 },
        agent: "build",
        model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
        cost: 0.0033,
        tokens: { input: 500, output: 18, reasoning: 2, cache: { read: 4, write: 1 } },
        finish: "stop",
        content: [
          { type: "reasoning", text: "Use the shell tool." },
          {
            type: "tool",
            id: "call_v2_shell",
            name: "shell",
            state: {
              status: "completed",
              input: { command: "go test ./..." },
              content: [{ type: "text", text: "ok" }],
              metadata: { exit: 0 },
            },
            time: { created: 1793354603000, completed: 1793354605000 },
          },
          {
            type: "tool",
            id: "call_v2_edit",
            name: "edit",
            state: {
              status: "completed",
              input: { path: "main.go", oldString: "a+b", newString: "a+b+1" },
              content: [{ type: "text", text: "edited" }],
            },
            time: { created: 1793354605500, completed: 1793354606000 },
          },
          { type: "text", text: "add now returns a+b+1" },
        ],
      }),
    );
    insert.run(
      "msg_v2_compact",
      "ses_oc_v2",
      "compaction",
      3,
      1793354609000,
      1793354609500,
      JSON.stringify({
        time: { created: 1793354609000 },
        status: "completed",
        reason: "auto",
        summary: "Compacted v2 context after the edit.",
        cost: 0.0002,
        tokens: { input: 200, output: 12, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    );
  } finally {
    db.close();
  }
}

function insertSession(
  db: Awaited<ReturnType<typeof openSqlite>>,
  row: { id: string; parent: string | null; title: string; created: number },
): void {
  db.prepare(
    `INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, "proj_demo", row.parent, row.id, "/tmp/demo-app", row.title, "1.18.21", row.created, row.created + 1000);
}

function insertMessage(
  db: Awaited<ReturnType<typeof openSqlite>>,
  id: string,
  sessionId: string,
  created: number,
  data: Record<string, unknown>,
): void {
  db.prepare(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`).run(
    id,
    sessionId,
    created,
    created,
    JSON.stringify(data),
  );
}

function insertPart(
  db: Awaited<ReturnType<typeof openSqlite>>,
  id: string,
  messageId: string,
  sessionId: string,
  created: number,
  data: Record<string, unknown>,
): void {
  db.prepare(
    `INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, messageId, sessionId, created, created, JSON.stringify(data));
}
