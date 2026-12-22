import { afterEach, describe, expect, it, vi } from "vitest";
import { Heaven, Sandbox, SandboxJob, type SandboxState } from "@heavendotdev/sdk";
import { HeavenSandbox } from "./index.js";

function job(client: Heaven, box: Sandbox, state: SandboxJob["state"], exitCode?: number, stdout = "") {
  return new SandboxJob(client, box, {
    sandbox: "owned",
    job: "j",
    state,
    reason: null,
    exit_code: exitCode ?? null,
    stdout,
    stderr: "",
    encoding: "utf-8",
    truncated: false,
    stdout_bytes: stdout.length,
    stderr_bytes: 0,
    next: "",
  });
}

function fixture() {
  const client = new Heaven({ apiKey: "test" });
  function box(state: SandboxState) {
    return new Sandbox(client, {
      sandbox: "owned",
      name: "my-project",
      state,
      reason: null,
      run: "run",
      size: "small",
      nested: false,
      template: null,
      template_digest: null,
      labels: {},
      protected: false,
      created_at: "2026-12-22T00:00:00Z",
      queued_at: null,
      queue_expires_at: null,
      started_at: null,
      stopped_at: null,
      stop_at: null,
      idle_timeout_seconds: null,
      idle_pause_at: null,
      cost: null,
    });
  }
  const queued = box("queued");
  const running = box("running");
  const stopped = box("stopped");
  const gone = box("deleted");
  const create = vi.spyOn(client.sandboxes, "create").mockResolvedValue(queued);
  const wait = vi.spyOn(queued, "wait").mockResolvedValue(running);
  const remove = vi.spyOn(running, "delete").mockResolvedValue(gone);
  const discard = vi.spyOn(queued, "delete").mockResolvedValue(gone);
  const sandbox = new HeavenSandbox({ id: "my-project", client, size: "small", seconds: 300 });
  return { sandbox, client, create, queued, running, stopped, wait, remove, discard };
}

describe("project credentials", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, "", " \t "])("requires a nonempty key without an explicit client (%j)", (value) => {
    vi.stubEnv("HEAVEN_API_KEY", value);
    expect(() => new HeavenSandbox()).toThrow(/HEAVEN_API_KEY/);
  });

  it("accepts a configured key", () => {
    vi.stubEnv("HEAVEN_API_KEY", "test");
    expect(new HeavenSandbox().client).toBeInstanceOf(Heaven);
  });

  it("uses the supplied client without requiring an environment key", () => {
    vi.stubEnv("HEAVEN_API_KEY", undefined);
    const client = new Heaven({ apiKey: "test" });
    expect(new HeavenSandbox({ client }).client).toBe(client);
  });
});

describe("HeavenSandbox", () => {
  it("coalesces starts and destroys only the sandbox it created", async () => {
    const { sandbox, create, remove } = fixture();
    await Promise.all([sandbox.start(), sandbox.start()]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      name: "my-project",
      size: "small",
      stopAfterSeconds: 300,
      wait: false,
      idempotencyKey: expect.any(String),
    });
    expect(sandbox.getInfo().metadata?.sandboxId).toBe("owned");
    await sandbox.destroy();
    await sandbox.destroy();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("leaves a conflicting name alone", async () => {
    const { create, remove, sandbox, client } = fixture();
    const get = vi.spyOn(client.sandboxes, "get");
    create.mockRejectedValue(new Error("name already in use"));
    await expect(sandbox.start()).rejects.toThrow("name already in use");
    await sandbox.destroy();
    expect(remove).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("reuses the idempotency key after losing the first reply", async () => {
    const { create, sandbox } = fixture();
    create.mockRejectedValueOnce(new Error("lost reply"));
    await expect(sandbox.start()).rejects.toThrow("lost reply");
    await sandbox.start();
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
  });

  it("deletes the start that it stopped waiting for", async () => {
    const { sandbox, wait, remove, discard } = fixture();
    wait.mockRejectedValueOnce(new Error("interrupted"));
    await expect(sandbox.start()).rejects.toThrow("interrupted");
    await sandbox.destroy();
    expect(discard).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
  });

  it("requires an explicit stop for a disk snapshot and restarts the same disk", async () => {
    const { sandbox, create, running, stopped } = fixture();
    const stop = vi.spyOn(running, "stop").mockResolvedValue(stopped);
    const snapshot = vi
      .spyOn(stopped, "snapshot")
      .mockResolvedValue({} as Awaited<ReturnType<Sandbox["snapshot"]>>);
    const start = vi.spyOn(stopped, "start").mockResolvedValue(running);
    await sandbox.start();
    await expect(sandbox.snapshot()).rejects.toThrow("Stop");
    expect(stop).not.toHaveBeenCalled();
    await sandbox.stop();
    await sandbox.snapshot("baseline");
    expect(snapshot).toHaveBeenCalledWith("baseline");
    await sandbox.start();
    expect(start).toHaveBeenCalledWith({ stopAfterSeconds: 300, wait: false });
    expect(create).toHaveBeenCalledOnce();
    expect(sandbox.getInfo().metadata).toEqual({ sandboxId: "owned", snapshot: "baseline" });
  });

  it("validates every upload mode before starting", async () => {
    const { sandbox, create } = fixture();
    await expect(sandbox.writeFiles([{ path: "/tmp/f", content: "x", mode: 0 }])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves binary data and quotes the target path", async () => {
    const { sandbox, client, running } = fixture();
    const upload = vi.spyOn(running, "writeFile").mockResolvedValue(1);
    const exec = vi
      .spyOn(running, "exec")
      .mockResolvedValue(job(client, running, "finished", 0));
    const bytes = Buffer.from([255]);
    await sandbox.writeFiles([{ path: "a b/file", content: bytes, mode: 0o600 }]);
    expect(upload).toHaveBeenCalledWith("/work/a b/file", bytes, { signal: undefined });
    expect(exec.mock.calls.map((c) => c[0])).toEqual([
      "mkdir -p -- '/work/a b'",
      "chmod 600 -- '/work/a b/file'",
    ]);
  });

  it("uses one job and returns combined streamed output with its final exit code", async () => {
    const { sandbox, client, running } = fixture();
    const started = job(client, running, "running");
    const exec = vi.spyOn(running, "exec").mockResolvedValue(started);
    vi.spyOn(started, "stream").mockImplementation(async function* () {
      yield job(client, running, "running", undefined, "one ");
      yield job(client, running, "finished", 7, "two");
    });
    vi.spyOn(started, "wait").mockResolvedValue(job(client, running, "finished", 7));
    if (!sandbox.executeCommand) throw new Error("Missing execution support");
    const result = await sandbox.executeCommand("uname", ["-s"], { timeout: 5000 });
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0][0]).toMatch(/^exec 2>&1; .*timeout -k 1s 5s/);
    expect(result.stdout).toBe("one two");
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(7);
  });
});
