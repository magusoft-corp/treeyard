# Caches and housekeeping

Treeyard reuses service images and seeded test data between workspaces, so a new stack starts in seconds instead of building and seeding again.
It also stops idle stacks, removes old caches and finds stacks whose workspace is gone, so a busy machine doesn't fill up.

## Shared images

Images you list under [`images`](/reference/configuration#images) in `treeyard.config.ts` are built once and shared by every workspace that would build the same thing.
Each image is tagged by a hash of:

- the Dockerfile;
- the files listed in its `inputs`, such as `package.json` and the lock file;
- the digest of every base image in its `FROM` lines;
- the platform, for example `linux/amd64`.

The tag looks like `treeyard/shop-api:4f1c9a0b2d3e5f67`, and your compose file uses it through the image's environment variable, such as `image: ${API_IMAGE}`.
A workspace whose branch changes the Dockerfile or an input gets a new hash and builds its own image; the others keep using theirs.
Shared images never reuse your main stack's own image tag.

## Seeded data snapshots

Seeding a database can take minutes.
With [`snapshots`](/reference/configuration#snapshots) in the config, Treeyard copies each listed volume after the first seed into a shared snapshot.
The snapshot is keyed on:

- the service's image;
- the files and folders in its `inputs`, such as migrations and seeders;
- the seed command;
- the platform.

A later stack with the same key gets that data restored into its own fresh volume and skips seeding.
A branch that changes a migration or a seeder gets a fresh seed and its own snapshot.
Databases are restored into each stack, never shared live.

**Reset to seed** in the Tests tab, or `ty seed <KEY>`, restores the matching snapshot again, or runs the seed command when none matches.
`ty seed <KEY> --fresh` always runs the seed command.
See [Tests and commands](/guide/tests-and-commands).

Named snapshots you save with **Save snapshot** or `ty snapshot save` belong to one workspace and are removed with it; they aren't caches.

## See what a workspace uses

The **Caches** tab of a workspace lists each image and seeded snapshot of its stack:

- where it comes from: shared by workspaces with the same hash, or built for this workspace only;
- the key it runs now;
- the key its next start would use: "same", or a new key with the reason, such as "Dockerfile, inputs or base image changed: builds again".

So you see a rebuild or a reseed coming before you start the stack.

## Turn caches off

Sometimes you want a build from scratch, for example to rule out a stale layer.
Turn caches off at the level you need:

| Scope | How |
| --- | --- |
| One new workspace | `ty add <KEY> … --no-cache`, or **Caches: Build everything** under **Run** in the New workspace dialog |
| One existing workspace | `ty start <KEY> --no-cache`, or switch off **Reuse caches for this stack** in its Caches tab |
| Turn them back on | `ty start <KEY> --cache`, or the same switch |
| Every new workspace of the project | `cache: false` in [`treeyard.config.ts`](/reference/configuration#cache) |

The change for an existing workspace applies from its next start.
With caches off, a workspace:

- builds its images with `docker build --no-cache`, tagged with its own key, and removes them with the workspace;
- neither restores nor saves shared snapshots, so it always seeds;
- runs hooks with `TY_NO_CACHE=1`, so your hooks can skip their own caches too.

Your package manager's own cache is outside Treeyard and is always shared.

## List and remove caches

```sh
npx ty cache ls        # every image and snapshot of this project
npx ty cache prune     # remove those no workspace uses
```

`ty cache ls` prints the kind, name, key, size and the workspaces that use each cache.
A cache that no workspace uses shows as "unused".
The newest snapshot of each name shows as "base, kept": eviction and pruning keep it, so the next workspace still starts from seeded data.
`--json` prints the full list.

`ty cache prune` lists the unused caches with their size, asks before it removes them, and refuses without a terminal unless you pass `--yes`.
It never removes a cache a workspace uses.

In the web UI, **Caches** in the sidebar shows the same list with the size, users and age of each cache.
**Remove** deletes one unused cache, and **Remove unused (N GB)** deletes them all.
The sidebar counter shows the total size.
See the [CLI reference](/reference/cli#ty-cache) for every option.

## Limits

[`limits`](/reference/configuration#limits) in `treeyard.config.ts` sets how much a project may use:

```ts
limits: { memoryPerStack: 2, maxRunning: 3, idleStopMinutes: 120, cacheMaxAgeDays: 30, cacheMaxGb: 20 },
```

| Key | Default | What it does |
| --- | --- | --- |
| `memoryPerStack` | `2` | GB counted for a stack whose services declare no `memory`. Used for the "Needs about N GB" check when you create a workspace and for "Room for about N more stacks" in the sidebar. |
| `maxRunning` | `3` | Most Treeyard stacks running at once on the machine. Starting one more is refused with the names of the running stacks; `ty start --force` goes past the limit. |
| `idleStopMinutes` | `120` | Stop a running stack after this many minutes without activity. `0` turns it off. |
| `cacheMaxAgeDays` | `30` | Remove unused caches older than this. |
| `cacheMaxGb` | `20` | Remove the oldest unused caches while all caches together are larger than this. |

Activity is anything Treeyard does with the workspace: creating or starting it, running tests, checks or named commands, or reading its environment (`ty env`, an agent's `get_workspace`).
The **Status** panel of a running workspace shows when its idle stack will stop.
A stopped stack keeps its data and port block; start it again when you need it.

## What runs on its own

While `ty ui`, the [machine service](/guide/machine-service) or the [desktop app](/guide/desktop-app) runs, Treeyard does housekeeping for every project it shows, every 5 minutes:

1. It stops stacks idle longer than `idleStopMinutes`.
2. It removes unused caches older than `cacheMaxAgeDays`, then the oldest unused ones while the total is above `cacheMaxGb`.
   A cache a workspace uses, and the newest snapshot of each name, always stay.

The UI also shows, under **Needs attention**, the workspaces whose branches were merged or deleted on origin, with **Remove…**.
Treeyard never removes a workspace on its own.

## ty housekeep

Without a UI running, run the same housekeeping once:

```sh
npx ty housekeep
```

```text
Stopped idle stacks: SHOP-140
Merged or deleted on origin, ready to remove: SHOP-131, SHOP-135  (ty rm <KEY>)
Evicted old caches: treeyard/shop-api:4f1c9a0b2d3e5f67
```

It prints "Nothing to do." when nothing applies.
Run it from cron or a systemd timer if you want it on a schedule.

## Orphaned stacks

An orphaned stack is a stack labelled as Treeyard's whose workspace is gone: it isn't in the registry, or its worktree folder was deleted by hand.
It may still run and hold ports and volumes.

**Orphaned** in the sidebar lists them across every project on the machine, with whether each still runs and which ports it holds.
**Remove stack and its data** removes one after you confirm.
From the command line:

```sh
npx ty prune
```

`ty prune` lists each orphaned stack with the reason, the number of its containers and its ports, asks once before removing them all, and refuses without a terminal unless you pass `--yes`.
It removes the containers and volumes of that compose project that Treeyard labelled as its own, and the project's networks; nothing else is touched.
It refuses a stack that isn't orphaned.

::: tip
Remove workspaces with `ty rm` or the UI rather than deleting their folders.
`ty rm` removes the stack, volumes, worktrees and port block in order, so nothing is left to prune.
:::
