import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { Heaven, HeavenError, type Sandbox } from "@heavendotdev/sdk";
import { MastraSandbox, SandboxAbortError, validateSandboxFileMode } from "@mastra/core/workspace";
import type {
  InstructionsOption,
  MastraSandboxOptions,
  ProviderStatus,
  SandboxInfo,
  SandboxStartResult,
  SandboxFileInput,
  WriteFilesOptions,
} from "@mastra/core/workspace";
import { HeavenProcesses, quote } from "./process-manager.js";

function clientFromEnv(): Heaven {
  const apiKey = process.env.HEAVEN_API_KEY?.trim();
  if (!apiKey) throw new Error("Set HEAVEN_API_KEY to a project key or supply a Heaven client.");
  return new Heaven({ apiKey });
}

export interface HeavenSandboxOptions extends Omit<MastraSandboxOptions, "processes"> {
  size?: "small" | "medium" | "large";
  /** Stop the sandbox this many seconds after each start. Its files are kept. Default: no limit. */
  seconds?: number;
  /** New sandbox name. An existing name is never adopted. */
  id?: string;
  /** Supply a client or set HEAVEN_API_KEY. The adapter never selects a local CLI login. */
  client?: Heaven;
  instructions?: InstructionsOption;
}

export class HeavenSandbox extends MastraSandbox {
  readonly name = "HeavenSandbox";
  readonly provider = "heaven";
  readonly id: string;
  status: ProviderStatus = "pending";
  readonly client: Heaven;
  declare readonly processes: HeavenProcesses;
  private readonly size?: string;
  private readonly seconds?: number;
  private box?: Sandbox;
  private requestId = randomUUID();
  private createdAt = new Date();
  private readonly instructions?: InstructionsOption;

  constructor(options: HeavenSandboxOptions = {}) {
    super({
      workingDirectory: "/work",
      ...options,
      name: "HeavenSandbox",
      processes: new HeavenProcesses(),
    });
    this.id = options.id ?? "mastra-" + randomUUID().slice(0, 12);
    this.size = options.size;
    this.seconds = options.seconds;
    this.instructions = options.instructions;
    this.client = options.client ?? clientFromEnv();
  }

  get sandbox(): Sandbox {
    if (!this.box) throw new Error("Start the sandbox before using it.");
    return this.box;
  }

  async start(): Promise<SandboxStartResult> {
    const restarting = this.box?.state === "stopped";
    if (!this.box) {
      // Retain the idempotency key across ambiguous replies. Never adopt by name.
      this.box = await this.client.sandboxes.create({
        name: this.id,
        size: this.size,
        stopAfterSeconds: this.seconds,
        idempotencyKey: this.requestId,
        wait: false,
      });
      this.createdAt = new Date(this.box.createdAt);
    }
    if (this.box.state === "stopped") {
      this.box = await this.box.start({ stopAfterSeconds: this.seconds, wait: false });
    }
    this.box = await this.box.wait();
    return { outcome: restarting ? "connected" : "created" };
  }

  async stop(): Promise<void> {
    if (this.box && this.box.state === "running") {
      this.box = await this.box.stop();
      this.status = "stopped";
    }
  }

  async destroy(): Promise<void> {
    if (!this.box) return;
    try {
      // By its ID, in any state. A queued start is cancelled.
      await this.box.delete();
    } catch (error) {
      if (!(error instanceof HeavenError && error.code === "not_found")) throw error;
    }
    this.box = undefined;
    this.lastSnapshot = undefined;
    this.requestId = randomUUID();
    this.status = "destroyed";
  }

  async writeFiles(files: SandboxFileInput[], options: WriteFilesOptions = {}): Promise<void> {
    const signal = options.abortSignal;
    for (const file of files) if (file.mode !== undefined) validateSandboxFileMode(file.mode);
    try {
      signal?.throwIfAborted();
      await this.ensureRunning();
      for (const { path, content, mode } of files) {
        const target = posix.resolve(this.workingDirectory ?? "/work", path);
        const parent = await this.sandbox.exec("mkdir -p -- " + quote(posix.dirname(target)), {
          signal,
        });
        if (parent.exitCode !== 0) throw new Error(parent.stderr || "Cannot create directory.");
        const bytes = typeof content === "string" ? Buffer.from(content) : content;
        await this.sandbox.writeFile(target, bytes, { signal });
        if (mode !== undefined) {
          const chmod = await this.sandbox.exec(
            "chmod " + mode.toString(8) + " -- " + quote(target),
            { signal },
          );
          if (chmod.exitCode !== 0) throw new Error(chmod.stderr || "Cannot set file mode.");
        }
      }
    } catch (error) {
      if (signal?.aborted) throw new SandboxAbortError("writeFiles", signal.reason);
      throw error;
    }
  }

  async snapshot(name = "mastra-" + randomUUID().slice(0, 12)): Promise<void> {
    if (this.sandbox.state !== "stopped")
      throw new Error("Stop the sandbox before taking a disk snapshot.");
    await this.sandbox.snapshot(name);
    this.lastSnapshot = name;
  }

  private lastSnapshot?: string;

  getInfo(): SandboxInfo {
    return {
      id: this.id,
      name: this.name,
      provider: this.provider,
      status: this.status,
      createdAt: this.createdAt,
      metadata: this.box ? { sandboxId: this.box.id, snapshot: this.lastSnapshot } : {},
    };
  }

  getInstructions(): string {
    const defaultInstructions =
      "Run one shell command at a time in a Linux sandbox. Keep project files in /work. Stopping ends processes and saves the disk.";
    if (typeof this.instructions === "function") return this.instructions({ defaultInstructions });
    return this.instructions ?? defaultInstructions;
  }
}
