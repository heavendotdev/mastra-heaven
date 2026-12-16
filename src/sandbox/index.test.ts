import { afterEach, describe, expect, it, vi } from "vitest";
import { Heaven, HeavenError, Sandbox, SandboxJob } from "@heavendotdev/sdk";
import { HeavenSandbox } from "./index.js";

function fixture() {
  const client = new Heaven({ apiKey: "test" });
  function box(phase: string, persistence?: "files") {
    return new Sandbox(client, {
      sandbox: "owned",
      ticket: "ticket",
      pending: phase === "queued",
      phase,
      persistence,
    });
  }
  const queued = box("queued");
  const running = box("running");
  const stopped = box("closed", "files");
  const gone = box("closed");
  const create = vi.spyOn(client.sandboxes, "create").mockResolvedValue(queued);
  const wait = vi.spyOn(queued, "wait").mockResolvedValue(running);
  const remove = vi.spyOn(running, "delete").mockResolvedValue(gone);
  const cancel = vi.spyOn(queued, "cancel").mockResolvedValue(gone);
  const sandbox = new HeavenSandbox({ id: "my-project", client, size: "small", seconds: 300 });
  return { sandbox, client, create, queued, running, stopped, wait, remove, cancel };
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
      seconds: 300,
      wait: false,
      requestId: expect.any(String),
    });
    expect(sandbox.getInfo().metadata?.sandboxId).toBe("owned");
    await sandbox.destroy();
    await sandbox.destroy();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("leaves a conflicting name alone", async () => {
    const { create, remove, sandbox, client } = fixture();
    const connect = vi.spyOn(client.sandboxes, "connect");
    create.mockRejectedValue(new Error("name already in use"));
    await expect(sandbox.start()).rejects.toThrow("name already in use");
    await sandbox.destroy();
    expect(remove).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("reuses the request ID after losing the first reply", async () => {
    const { create, sandbox } = fixture();
    create.mockRejectedValueOnce(new Error("lost reply"));
    await expect(sandbox.start()).rejects.toThrow("lost reply");
    await sandbox.start();
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
  });

  it.each([true, false])("cleans up after a wait failure, dispatch race %s", async (race) => {
    const { sandbox, client, wait, remove, cancel, running } = fixture();
    wait.mockRejectedValueOnce(new Error("interrupted"));
    const ticket = vi.spyOn(client.sandboxes, "ticket").mockResolvedValue(running);
    if (race) cancel.mockRejectedValueOnce(new HeavenError("conflict", "running", { status: 409 }));
    await expect(sandbox.start()).rejects.toThrow("interrupted");
    await sandbox.destroy();
    expect(cancel).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledTimes(race ? 1 : 0);
    if (race) expect(ticket).toHaveBeenCalledWith("ticket");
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
    expect(snapshot).toHaveBeenCalledWith("baseline", { waitForDurable: true });
    await sandbox.start();
    expect(start).toHaveBeenCalledWith({ seconds: 300, wait: false });
    expect(create).toHaveBeenCalledOnce();
    expect(sandbox.getInfo().metadata).toEqual({ sandboxId: "owned", snapshot: "baseline" });
  });

  it("validates every upload mode before starting", async () => {
    const { sandbox, create } = fixture();
    await expect(sandbox.writeFiles([{ path: "/tmp/f", content: "x", mode: 0 }])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves binary data and quotes the target path", async () => {
    const { sandbox, running } = fixture();
    const upload = vi.spyOn(running, "writeFile").mockResolvedValue(1);
    const exec = vi
      .spyOn(running, "exec")
      .mockResolvedValue(new SandboxJob(running, { job: "j", pending: false, exit_code: 0 }));
    const bytes = Buffer.from([255]);
    await sandbox.writeFiles([{ path: "a b/file", content: bytes, mode: 0o600 }]);
    expect(upload).toHaveBeenCalledWith("/work/a b/file", bytes, { signal: undefined });
    expect(exec.mock.calls.map((c) => c[0])).toEqual([
      "mkdir -p -- '/work/a b'",
      "chmod 600 -- '/work/a b/file'",
    ]);
  });

  it("uses one job and returns combined streamed UTF-8 output with its final exit code", async () => {
    const { sandbox, running } = fixture();
    const job = new SandboxJob(running, { job: "j", pending: true });
    const exec = vi.spyOn(running, "exec").mockResolvedValue(job);
    vi.spyOn(job, "stream").mockImplementation(async function* () {
      yield Uint8Array.from([0xc3]);
      yield Uint8Array.from([0xa9]);
    });
    vi.spyOn(job, "wait").mockResolvedValue(
      new SandboxJob(running, { job: "j", pending: false, exit_code: 7 }),
    );
    if (!sandbox.executeCommand) throw new Error("Missing execution support");
    const result = await sandbox.executeCommand("uname", ["-s"], { timeout: 5000 });
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0][0]).toContain("timeout -k 1s 5s");
    expect(result.stdout).toBe("é");
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(7);
  });
});
