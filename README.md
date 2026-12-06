# Heaven (heaven.dev) for Mastra

Run Mastra workspace commands on a persistent Linux Computer in a Heaven pool. Configure the host application with a Heaven credential in `HEAVEN_API_KEY` or pass an SDK client. It needs Node.js 22.13 or newer and `@mastra/core` 1.87 or a later 1.x.

```sh
npm install @heavendotdev/mastra
```

```ts
import { Workspace } from '@mastra/core/workspace';
import { HeavenSandbox } from '@heavendotdev/mastra';

const sandbox = new HeavenSandbox({ pool: 'my-pool' });
const workspace = new Workspace({ sandbox });
try {
  await workspace.init();
  const result = await sandbox.executeCommand('uname', ['-s']);
  console.log(result.stdout);
} finally {
  await sandbox.destroy();
}
```

Supply `organization` if your credential reaches several organizations. Each instance creates its own Computer. A name collision fails. Keep the instance to stop and restart the same Computer with its files intact. Destroy deletes it by its Heaven ID. The API credential stays in the application.

Commands stream stdout and stderr for up to one hour. Managed processes accept closed stdin. Read files through shell commands and upload bytes with `writeFiles`. Call `snapshot()` to save the Computer’s disk. Interactive stdin, filesystem mounts, desktop control, creating a new sandbox from a Mastra checkpoint, and port publishing are outside this adapter.

See the [Heaven SDK guide](https://heaven.dev/docs/sdks).
