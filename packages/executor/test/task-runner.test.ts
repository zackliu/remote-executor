import test from "node:test";
import assert from "node:assert/strict";

import { startTaskRun } from "../src/task-runner";

test("startTaskRun captures stdout and completes successfully", async () => {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  const completion = new Promise<{ ok: boolean; exitCode: number | null; durationMs: number }>((resolve, reject) => {
    startTaskRun(
      "req-01",
      {
        command: process.platform === "win32" ? "echo hello" : "printf 'hello\\n'",
        pty: false
      },
      {
        onStdout: (chunk) => stdoutChunks.push(chunk),
        onStderr: (chunk) => stderrChunks.push(chunk),
        onClose: resolve,
        onError: reject
      }
    );
  });

  const result = await completion;
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.match(stdoutChunks.join(""), /hello/);
  assert.equal(stderrChunks.join(""), "");
});

test("startTaskRun can be cancelled", async () => {
  const command = process.platform === "win32"
    ? "powershell -NoProfile -Command \"Start-Sleep -Seconds 5\""
    : "sleep 5";

  const completion = new Promise<{ ok: boolean; exitCode: number | null; cancellationRequested: boolean }>((resolve, reject) => {
    const task = startTaskRun(
      "req-02",
      {
        command,
        pty: false
      },
      {
        onStdout: () => {},
        onStderr: () => {},
        onClose: resolve,
        onError: reject
      }
    );

    setTimeout(() => {
      task.cancel("test");
    }, 200);
  });

  const result = await completion;
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, null);
  assert.equal(result.cancellationRequested, true);
});
