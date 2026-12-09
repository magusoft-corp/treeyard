# Spike: nested root-plus-submodule worktrees

This answers the spec's open question "Does the nested root-plus-submodule worktree layout hold up on current Git versions?".
The script is [scripts/spike-nested-worktrees.sh](https://github.com/magusoft-corp/treeyard/blob/master/scripts/spike-nested-worktrees.sh); CI runs it on Linux and macOS.

## Result

The layout holds on Git 2.53 (Linux x64, run locally) and on the Git versions of the CI images (Linux and macOS).

| Step | Git's behaviour | What Treeyard does |
|---|---|---|
| `git worktree add` for the root | Submodule paths are empty folders | Nothing; these are the mount points |
| `git -C <main>/<sub> worktree add <ws>/<sub>` | Works into the empty folder; the `.git` file points into the main checkout's `modules/` | Adds each chosen repo this way, so nothing is cloned |
| Commit in a repo worktree | Root shows the submodule as a moved pointer | Root cleanliness check uses `--ignore-submodules=all` |
| `git worktree remove` for a repo | Works without force when clean; deletes the folder | Removes repos before the root |
| `git worktree remove` for the root | Refuses (`contains modified or untracked files`) because the submodule folder is now missing | Recreates the empty submodule folders, then removes without force |
| Root with submodules initialised inside it (`git submodule update --init` run by hand) | Refuses: `working trees containing submodules cannot be moved or removed` | After its own cleanliness checks of the root and each initialised submodule, deletes the folder and runs `git worktree prune` |
| A branch already checked out elsewhere | Refuses | The UI and CLI offer "detached" instead |

No force flag is ever needed on the normal path.
