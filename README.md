# Heaven for Mastra

[Heaven](https://heaven.dev) provides fast, reliable, and cheap sandboxes for coding agents. Run a Mastra workspace in its own Linux VM. Use Node.js 22.13 or newer and `@mastra/core` 1.87 or later in the 1.x series.

Install `npm install @heavendotdev/mastra`. Set `HEAVEN_API_KEY` to a [project key](https://heaven.dev/docs/keys) in the host environment or supply a configured client from Heaven SDK 0.12. Without a client, the adapter rejects a missing or blank key before it can use a local CLI login. Check your [budget](https://heaven.dev/docs/spending). Grant lifecycle, exec, logs, result and file permissions for the operations you use.

```ts
import { Workspace } from "@mastra/core/workspace";
import { HeavenSandbox } from "@heavendotdev/mastra";

const sandbox = new HeavenSandbox({ size: "small", seconds: 300 });
const workspace = new Workspace({ sandbox });
try {
  await workspace.init();
  const result = await sandbox.executeCommand!("uname", ["-s"]);
  console.log(result.stdout);
} finally {
  await sandbox.destroy();
}
```

## Upgrading from 0.1

Use a project key in place of pool and organization options. Each instance creates its own sandbox. A name collision fails. Access the SDK handle through `sandbox.sandbox` after starting it. Keep the instance to stop and restart with files intact. Stopping ends processes. Destroy deletes the sandbox by its stable ID.

Use `/work` for project files. Upload up to 1 MiB per file with `writeFiles`. After an explicit stop, `await sandbox.snapshot("baseline")` creates a separate named disk save. This can include credentials. The save outlives sandbox deletion and needs explicit cleanup. Mastra checkpoint restoration is unavailable.

Run one foreground job per sandbox at a time. Heaven combines stdout and stderr into `stdout`. Long output can be truncated, so redirect full logs to a file. Set a command timeout in milliseconds for a guest deadline. `seconds` stops the whole sandbox that long after each start and keeps its files. Without it, the sandbox runs until you stop or destroy it. Aborting a local read leaves the job running. Individual remote kill and interactive stdin are unavailable. Use the job ID to [check a job](https://heaven.dev/docs/jobs) after a disconnect.

See the [Heaven SDK guide](https://heaven.dev/docs/sdks).
