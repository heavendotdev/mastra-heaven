import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Workspace } from "@mastra/core/workspace";
import { HeavenSandbox } from "../dist/index.js";

export async function check({ afterStart = async () => {} } = {}) {
  const sandbox = new HeavenSandbox({
    id: "sbx-test-m-" + randomUUID().slice(0, 10),
    pool: process.env.HEAVEN_POOL,
    organization: process.env.HEAVEN_ORGANIZATION,
  });
  const workspace = new Workspace({ sandbox });
  try {
    await workspace.init();
    await sandbox.ensureRunning();
    await afterStart(sandbox.computerId);
    const uname = await sandbox.executeCommand("uname", ["-s"]);
    assert.equal(uname.stdout.trim(), "Linux");
    const bytes = Buffer.from([0, 10, 127, 128, 255]);
    await sandbox.writeFiles([{ path: "/tmp/sample.bin", content: bytes, mode: 0o600 }]);
    const result = await sandbox.executeCommand("base64", ["/tmp/sample.bin"]);
    assert.deepEqual(Buffer.from(result.stdout.trim(), "base64"), bytes);
    const quoted = await sandbox.executeCommand("printf", ["%s", "a'b $USER"]);
    assert.equal(quoted.stdout, "a'b $USER");
    const err = await sandbox.executeCommand('echo "$CHECK" >&2; exit 7', [], {
      env: { CHECK: "hello" },
      cwd: "/tmp",
    });
    assert.equal(err.stderr.trim(), "hello");
    assert.equal(err.exitCode, 7);
    console.log(sandbox.id, "Linux, binary file, argv, stderr and exit status passed");
  } finally {
    await sandbox.destroy();
  }
}
if (import.meta.main) await check();
