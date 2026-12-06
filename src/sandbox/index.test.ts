import { describe, expect, it, vi } from "vitest";
import { Heaven } from "@heavendotdev/sdk";
import { HeavenSandbox } from "./index.js";

function fixture() {
  const client = new Heaven();
  const create = vi.spyOn(client.computers, "create").mockResolvedValue({
    operation: { id: "create", computer_id: "owned" },
  } as Awaited<ReturnType<typeof client.computers.create>>);
  const wait = vi
    .spyOn(client.operations, "wait")
    .mockResolvedValue({ state: "complete" } as Awaited<ReturnType<typeof client.operations.wait>>);
  const remove = vi
    .spyOn(client.computers, "delete")
    .mockResolvedValue({ results: [{ operation: { id: "delete" } }] } as Awaited<
      ReturnType<typeof client.computers.delete>
    >);
  return {
    sandbox: new HeavenSandbox({ id: "my-project", pool: "my-pool", client }),
    create,
    wait,
    remove,
    client,
  };
}

describe("HeavenSandbox", () => {
  it("coalesces starts and destroys only the Computer it created", async () => {
    const { sandbox, create, remove } = fixture();
    await Promise.all([sandbox.start(), sandbox.start()]);
    expect(create).toHaveBeenCalledTimes(1);
    await sandbox.destroy();
    await sandbox.destroy();
    expect(remove).toHaveBeenCalledExactlyOnceWith("owned");
  });

  it("leaves a conflicting name alone", async () => {
    const { create, remove, sandbox } = fixture();
    create.mockRejectedValue(new Error("name already in use"));
    await expect(sandbox.start()).rejects.toThrow("name already in use");
    await sandbox.destroy();
    expect(remove).not.toHaveBeenCalled();
  });

  it("retains ownership if the create wait fails", async () => {
    const { wait, remove, sandbox } = fixture();
    wait.mockRejectedValueOnce(new Error("connection interrupted"));
    await expect(sandbox.start()).rejects.toThrow();
    await sandbox.destroy();
    expect(remove).toHaveBeenCalledWith("owned");
  });

  it("resumes the same stopped Computer and waits for a snapshot", async () => {
    const { sandbox, client, wait } = fixture();
    await sandbox.start();
    const change = { operation: { id: "power" } } as Awaited<
      ReturnType<typeof client.computers.stop>
    >;
    vi.spyOn(client.computers, "stop").mockResolvedValue(change);
    const start = vi.spyOn(client.computers, "start").mockResolvedValue(change);
    await sandbox.stop();
    await sandbox.start();
    expect(start).toHaveBeenCalledWith("owned");
    const snapshot = vi.spyOn(client, "command").mockResolvedValue({
      data: { operation: { id: "snap" } },
      status: 200,
      exitStatus: 0,
    } as Awaited<ReturnType<typeof client.command>>);
    await sandbox.snapshot();
    expect(snapshot).toHaveBeenCalledWith("snapshot create", { computer: "owned" });
    expect(wait).toHaveBeenCalledWith("snap");
    expect(sandbox.getInfo().metadata).toEqual({ computerId: "owned" });
  });

  it("validates every upload mode before starting", async () => {
    const { sandbox, create } = fixture();
    await expect(sandbox.writeFiles([{ path: "/tmp/f", content: "x", mode: 0 }])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves binary data and file mode", async () => {
    const { sandbox, client } = fixture();
    const upload = vi.spyOn(client.files, "upload").mockResolvedValue({ path: "/tmp/f", bytes: 1 });
    const bytes = Buffer.from([255]);
    await sandbox.writeFiles([{ path: "/tmp/f", content: bytes, mode: 0o600 }]);
    expect(upload).toHaveBeenCalledWith("owned", "/tmp/f", bytes, {
      mode: 0o600,
      signal: undefined,
    });
  });
});
