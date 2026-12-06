import { randomUUID } from "node:crypto";
import { Heaven, HeavenError, type OperationResult } from "@heavendotdev/sdk";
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
import { HeavenProcesses } from "./process-manager.js";

export interface HeavenSandboxOptions extends Omit<MastraSandboxOptions, "processes"> {
  pool: string;
  organization?: string;
  /** New Computer name. An existing name is never adopted. */
  id?: string;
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
  private readonly pool: string;
  private readonly organization?: string;
  private ownedId?: string;
  private creation?: string;
  private requestId = randomUUID();
  private stopped = false;
  private createdAt = new Date();
  private readonly instructions?: InstructionsOption;

  constructor(options: HeavenSandboxOptions) {
    super({ ...options, name: "HeavenSandbox", processes: new HeavenProcesses() });
    this.id = options.id ?? "mastra-" + randomUUID().slice(0, 12);
    this.pool = options.pool;
    this.instructions = options.instructions;
    this.organization = options.organization;
    this.client = options.client ?? new Heaven();
  }

  get computerId(): string {
    if (!this.ownedId) throw new Error("Start the sandbox before using its Computer.");
    return this.ownedId;
  }

  private async waitForChange(id: string) {
    const op = await this.client.operations.wait(id);
    if (op.state !== "complete") throw new Error(op.message ?? "Computer operation " + op.state);
  }

  async start(): Promise<SandboxStartResult> {
    if (!this.ownedId) {
      const result = await this.client.computers.create(
        {
          name: this.id,
          pool: this.pool,
          organization: this.organization,
        },
        { requestId: this.requestId },
      );
      if (!("operation" in result) || !result.operation.computer_id)
        throw new Error("Missing Computer operation.");
      this.ownedId = result.operation.computer_id;
      this.creation = result.operation.id;
      this.createdAt = result.operation.created_at
        ? new Date(result.operation.created_at)
        : new Date();
    }
    if (this.creation) {
      await this.waitForChange(this.creation);
      this.creation = undefined;
      return { outcome: "created" };
    }
    if (this.stopped) {
      await this.waitForChange((await this.client.computers.start(this.computerId)).operation.id);
      this.stopped = false;
    }
    return { outcome: "connected" };
  }

  async stop(): Promise<void> {
    if (this.ownedId && !this.stopped) {
      await this.processes.killAll();
      await this.waitForChange((await this.client.computers.stop(this.ownedId)).operation.id);
      this.stopped = true;
      this.status = "stopped";
    }
  }

  async destroy(): Promise<void> {
    if (!this.ownedId) return;
    await this.processes.killAll();
    try {
      const result = await this.client.computers.delete(this.ownedId);
      const item = result.results?.[0];
      if (item?.error?.kind !== "not_found") {
        if (!item?.operation || item.error)
          throw new Error(item?.error?.message ?? "Missing deletion operation.");
        await this.waitForChange(item.operation.id);
      }
    } catch (error) {
      if (!(error instanceof HeavenError && error.kind === "not_found")) throw error;
    }
    this.ownedId = undefined;
    this.creation = undefined;
    this.requestId = randomUUID();
    this.stopped = false;
    this.status = "destroyed";
  }

  async writeFiles(files: SandboxFileInput[], options: WriteFilesOptions = {}): Promise<void> {
    const signal = options.abortSignal;
    for (const file of files) if (file.mode !== undefined) validateSandboxFileMode(file.mode);
    try {
      signal?.throwIfAborted();
      await this.ensureRunning();
      for (const { path, content, mode } of files) {
        await this.client.files.upload(this.computerId, path, content, { mode, signal });
      }
    } catch (error) {
      if (signal?.aborted) throw new SandboxAbortError("writeFiles", signal.reason);
      throw error;
    }
  }

  async snapshot(): Promise<void> {
    await this.ensureRunning();
    const result = await this.client.command<OperationResult>("snapshot create", {
      computer: this.computerId,
    });
    await this.waitForChange(result.data.operation.id);
  }

  getInfo(): SandboxInfo {
    return {
      id: this.id,
      name: this.name,
      provider: this.provider,
      status: this.status,
      createdAt: this.createdAt,
      metadata: this.ownedId ? { computerId: this.ownedId } : {},
    };
  }

  getInstructions(): string {
    const defaultInstructions =
      "Run shell commands in a persistent Linux Computer. Files survive a stop and start.";
    if (typeof this.instructions === "function") return this.instructions({ defaultInstructions });
    return this.instructions ?? defaultInstructions;
  }
}
