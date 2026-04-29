import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import type { ToolInvocation } from "@remote-agent/contracts";

export type TaskRunArgs = Extract<ToolInvocation, { tool: "task.run" }>["args"];

export type CompletedTask = {
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  cancellationRequested: boolean;
  timedOut: boolean;
};

export type StartedTask = {
  taskId: string;
  requestId: string;
  args: TaskRunArgs;
  startedAt: Date;
  cancel: (reason?: string) => void;
};

type TaskRunnerCallbacks = {
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
  onClose: (result: CompletedTask) => void;
  onError: (error: Error) => void;
};

type RunningTaskState = {
  taskId: string;
  startedAt: number;
  child: ChildProcessByStdio<null, Readable, Readable>;
  timeout: NodeJS.Timeout | undefined;
  closed: boolean;
  cancellationRequested: boolean;
  timedOut: boolean;
};

export class UnsupportedTaskRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedTaskRunError";
  }
}

export function startTaskRun(
  requestId: string,
  args: TaskRunArgs,
  callbacks: TaskRunnerCallbacks
): StartedTask {
  if (args.pty) {
    throw new UnsupportedTaskRunError("PTY task.run is not supported in v1.");
  }

  const shell = process.platform === "win32"
    ? process.env.ComSpec ?? "cmd.exe"
    : process.env.SHELL ?? "/bin/sh";

  const shellArgs = process.platform === "win32"
    ? ["/d", "/s", "/c", args.command]
    : ["-lc", args.command];

  const child = spawn(shell, shellArgs, {
    cwd: args.cwd,
    env: {
      ...process.env,
      ...args.env
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });

  const state: RunningTaskState = {
    taskId: randomUUID(),
    startedAt: Date.now(),
    child,
    timeout: undefined,
    closed: false,
    cancellationRequested: false,
    timedOut: false
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  child.stdout.on("data", (chunk: string) => {
    callbacks.onStdout(chunk);
  });

  child.stderr.on("data", (chunk: string) => {
    callbacks.onStderr(chunk);
  });

  child.once("error", (error) => {
    if (state.closed) {
      return;
    }

    state.closed = true;
    clearTimeoutIfPresent(state.timeout);
    callbacks.onError(error);
  });

  child.once("close", (exitCode) => {
    if (state.closed) {
      return;
    }

    state.closed = true;
    clearTimeoutIfPresent(state.timeout);
    callbacks.onClose({
      ok: !state.cancellationRequested && !state.timedOut && exitCode === 0,
      exitCode: state.cancellationRequested || state.timedOut ? null : exitCode,
      durationMs: Date.now() - state.startedAt,
      cancellationRequested: state.cancellationRequested,
      timedOut: state.timedOut
    });
  });

  if (args.timeoutMs) {
    state.timeout = setTimeout(() => {
      if (state.closed) {
        return;
      }

      state.timedOut = true;
      terminateChild(child);
    }, args.timeoutMs);
  }

  return {
    taskId: state.taskId,
    requestId,
    args,
    startedAt: new Date(state.startedAt),
    cancel: () => {
      if (state.closed || state.cancellationRequested) {
        return;
      }

      state.cancellationRequested = true;
      terminateChild(child);
    }
  };
}

function terminateChild(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (process.platform === "win32") {
    child.kill();
    return;
  }

  child.kill("SIGTERM");
}

function clearTimeoutIfPresent(timeout: NodeJS.Timeout | undefined): void {
  if (timeout) {
    clearTimeout(timeout);
  }
}
