import { randomUUID } from "node:crypto";
import type { ExecStream } from "@heavendotdev/sdk";
import { ProcessHandle, SandboxProcessManager } from "@mastra/core/workspace";
import type { SpawnProcessOptions, CommandResult } from "@mastra/core/workspace";
import type { HeavenSandbox } from "./index.js";

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function invocation(command: string, options: SpawnProcessOptions, directory?: string) {
  const env: string[] = [];
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key))
      throw new Error("Invalid environment variable name.");
    if (value !== undefined) env.push(quote(key + "=" + value));
  }
  const cwd = options.cwd ?? directory;
  return (
    (cwd ? "cd -- " + quote(cwd) + " && " : "") +
    ["exec env", ...env, "sh -c", quote(command)].join(" ")
  );
}

class HeavenProcess extends ProcessHandle {
  readonly pid = randomUUID();
  exitCode: number | undefined;
  readonly done: Promise<CommandResult>;

  constructor(
    private readonly run: ExecStream,
    options: SpawnProcessOptions,
    private readonly stop: AbortController,
    readonly timed?: AbortSignal,
  ) {
    super(options);
    this.done = this.collect();
    void this.done.catch(() => {});
  }

  private async collect(): Promise<CommandResult> {
    const start = Date.now();
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
    const emit = (stream: "stdout" | "stderr", data: string) => {
      if (!data) return;
      if (stream === "stdout") this.emitStdout(data);
      else this.emitStderr(data);
    };
    try {
      for await (const { stream, data } of this.run)
        emit(stream, decoders[stream].decode(data, { stream: true }));
      if (this.run.exitCode === undefined) throw new Error("Command ended without an exit status.");
      this.exitCode = this.run.exitCode;
    } catch (error) {
      this.exitCode = 137;
      if (!this.stop.signal.aborted && !this.timed?.aborted) throw error;
    } finally {
      emit("stdout", decoders.stdout.decode());
      emit("stderr", decoders.stderr.decode());
    }
    return {
      success: this.exitCode === 0,
      exitCode: this.exitCode,
      stdout: this.stdout,
      stderr: this.stderr,
      executionTimeMs: Date.now() - start,
      killed: this.stop.signal.aborted || this.timed?.aborted,
      timedOut: this.timed?.aborted,
    };
  }

  override wait() {
    return this.done;
  }
  async kill() {
    if (this.exitCode !== undefined || this.stop.signal.aborted) return false;
    this.stop.abort();
    return true;
  }
  async sendStdin(): Promise<void> {
    throw new Error("Heaven exec has no interactive stdin.");
  }
}

export class HeavenProcesses extends SandboxProcessManager<HeavenSandbox> {
  async spawn(command: string, options: SpawnProcessOptions = {}) {
    if (options.stdinMode === "pipe") throw new Error("Heaven exec has no interactive stdin.");
    const stop = new AbortController();
    const timed =
      options.timeout && options.timeout > 0 ? AbortSignal.timeout(options.timeout) : undefined;
    const signals = [stop.signal];
    if (timed) signals.push(timed);
    if (options.abortSignal) signals.push(options.abortSignal);
    const run = await this.sandbox.client.execStream(
      this.sandbox.computerId,
      invocation(command, options, this.sandbox.workingDirectory),
      { signal: AbortSignal.any(signals) },
    );
    const handle = new HeavenProcess(run, options, stop, timed);
    this._tracked.set(handle.pid, handle);
    return handle;
  }

  async list() {
    return [...this._tracked.values()].map((handle) => ({
      pid: handle.pid,
      command: handle.command,
      running: handle.exitCode === undefined,
      exitCode: handle.exitCode,
    }));
  }

  async killAll() {
    await Promise.all(
      [...this._tracked.values()]
        .filter((h) => h.exitCode === undefined)
        .map((h) => this.kill(h.pid)),
    );
  }
}
