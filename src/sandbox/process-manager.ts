import type { SandboxJob } from "@heavendotdev/sdk";
import { ProcessHandle, SandboxProcessManager } from "@mastra/core/workspace";
import type { SpawnProcessOptions, CommandResult } from "@mastra/core/workspace";
import type { HeavenSandbox } from "./index.js";

export function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function invocation(command: string, options: SpawnProcessOptions, directory?: string) {
  const env: string[] = [];
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key))
      throw new Error("Invalid environment variable name.");
    if (value !== undefined) env.push(quote(key + "=" + value));
  }
  const timeout = options.timeout ?? 0;
  if (!Number.isFinite(timeout) || timeout < 0) throw new Error("Invalid command timeout.");
  const deadline = timeout ? ["timeout", "-k", "1s", String(timeout / 1000) + "s"] : [];
  const cwd = options.cwd ?? directory;
  return (
    (cwd ? "cd -- " + quote(cwd) + " && " : "") +
    ["exec env", ...env, ...deadline, "sh -c", quote(command)].join(" ")
  );
}

class HeavenProcess extends ProcessHandle {
  readonly pid: string;
  exitCode: number | undefined;
  readonly done: Promise<CommandResult>;

  constructor(
    private readonly run: SandboxJob,
    options: SpawnProcessOptions,
  ) {
    super(options);
    this.pid = run.job;
    this.done = this.collect(options);
    void this.done.catch(() => {});
  }

  private async collect(options: SpawnProcessOptions): Promise<CommandResult> {
    const start = Date.now();
    const signal = options.abortSignal;
    const decoder = new TextDecoder();
    for await (const bytes of this.run.stream(0, { signal })) {
      const text = decoder.decode(bytes, { stream: true });
      if (text) this.emitStdout(text);
    }
    const tail = decoder.decode();
    if (tail) this.emitStdout(tail);
    const job = await this.run.wait({ signal });
    if (job.exitCode === undefined) throw new Error("Command ended without an exit status.");
    this.exitCode = job.exitCode;
    return {
      success: this.exitCode === 0,
      exitCode: this.exitCode,
      stdout: this.stdout,
      stderr: this.stderr,
      executionTimeMs: Date.now() - start,
      timedOut: !!options.timeout && this.exitCode === 124,
    };
  }

  override wait() {
    return this.done;
  }
  async kill() {
    // Disconnecting from a job does not stop it on Heaven.
    return false;
  }
  async sendStdin(): Promise<void> {
    throw new Error("Heaven exec has no interactive stdin.");
  }
}

export class HeavenProcesses extends SandboxProcessManager<HeavenSandbox> {
  async spawn(command: string, options: SpawnProcessOptions = {}) {
    if (options.stdinMode === "pipe") throw new Error("Heaven exec has no interactive stdin.");
    options.abortSignal?.throwIfAborted();
    const run = await this.sandbox.sandbox.exec(
      invocation(command, options, this.sandbox.workingDirectory),
      { wait: false, signal: options.abortSignal },
    );
    const handle = new HeavenProcess(run, options);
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
