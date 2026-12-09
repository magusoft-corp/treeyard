# Reviewing pull requests

`ty review` turns a colleague's change into a workspace with its own stack and seeded data, so you can run and test it without touching your own work.
A change in one repo gets one worktree; a change across three repos gets three.

## Start a review

```sh
ty review https://github.com/acme/shop-api/pull/12
ty review '#12'              # pull request 12 of the root repo
ty review api#12             # pull request 12 of the api repo
ty review feature/SHOP-142   # a branch name
```

`ty review` accepts:

| Query | Meaning |
| --- | --- |
| A pull request link | `https://<host>/<owner>/<repo>/pull/<number>`; Treeyard finds the root or repo whose `origin` is that repository |
| `#12` | Pull request 12 of the root repo |
| `api#12` | Pull request 12 of the repo named `api` in the config |
| A branch link | `https://<host>/<owner>/<repo>/tree/<branch>` |
| A branch name | For example `feature/SHOP-142`; a leading `origin/` or `refs/heads/` is dropped |
| `owner:branch` | What GitHub's copy button gives for a fork's branch; the `owner:` part is dropped |

::: tip Quote `#12`
Most shells treat `#` at the start of a word as a comment, so write `'#12'` or `api#12`.
:::

Treeyard prints a line per repo with the branch, or "no such branch", and the pull request with its state and checks.
Then it shows the plan and creates the workspace exactly as [`ty add`](/guide/workspaces#create-a-workspace) does.

## How repos are chosen

Treeyard fetches the branch from `origin` in the root and in every repo that has a checkout in the main project, and checks it out wherever it exists:

- a repo that has the branch gets a worktree on it;
- a repo without the branch is left out;
- the root is always part of a workspace, so a root without the branch stays at its base, detached.

When a pull request exists for the branch, its target branch becomes the repo's base, so `ty diff` and the ahead and behind counts compare against what the change will merge into.

When no repo has the branch on `origin`, `ty review` stops with an error.

### Restrict the repos

Name repos after the query to take only those:

```sh
ty review feature/SHOP-142 api           # only api, even if web has the branch too
ty review feature/SHOP-142 root api web
```

A named repo that lacks the branch is still included, detached at its base.
The root counts only when you name it as `root`; otherwise it stays at its base, detached.
An unknown repo name, or a repo without a checkout in the main project, stops the command with an error.

## Key and title

Without `--key`, Treeyard suggests a key, the first that matches the project's key pattern:

1. a ticket key in the branch name, or else in the pull request title, such as `SHOP-142` (words like `patch-1` or `fix-2` don't count);
2. `PR-<number>` when there is a pull request;
3. the last part of the branch name as a lowercase slug.

The title defaults to the pull request's title.
Pass `--key` and `--title` to choose your own; when no key can be made, Treeyard asks for `--key`.

## Options

`ty review` takes the creation options of `ty add`, except `--resume` and `--rollback`:

| Option | Effect |
| --- | --- |
| `-k`, `--key <key>` | Workspace key |
| `-t`, `--title <title>` | Title shown in the UI |
| `--run <service>=docker\|host\|off` | Where a service runs |
| `--with <services>` | Turn on optional services |
| `--no-ports` | Internal only: no port block |
| `--no-cache` | Build images for this workspace only |
| `--no-start` | Create without starting the stack |
| `--keep` | On failure, keep the finished steps |
| `--trust` | Trust the hooks and compose files without asking |
| `--dry-run` | Show the plan without changing anything |
| `-v`, `--verbose` | Print command output |

A failed review workspace continues or rolls back like any other, with `ty add <KEY> --resume` or `ty add <KEY> --rollback`.
See the [command reference](/reference/cli#ty-review) for every detail.

::: warning Review the hooks first
The workspace runs the branch's own hooks, compose files and templates.
Treeyard asks you to review them at the commit the root checks out before it creates anything, unless you pass `--trust`.
:::

## Branches that are checked out elsewhere

Git checks out a branch in only one folder.
When the branch is already checked out in the main checkout or in another folder, and `origin` has it, the workspace gets it detached, at what `origin` has, and `ty review` says so.

When a workspace already has the branch, `ty review` stops and points you to that workspace: update it with `ty pull <KEY>` instead.
Pass `--key` to create a second one anyway.

Treeyard keeps your local branch of the same name in step with `origin`:

- a local branch that is behind is fast-forwarded to what was pushed, unless it is checked out somewhere;
- a local branch that has diverged is left alone, with a warning to choose detached to see what was pushed;
- when `origin` no longer has the branch but you do, your local branch is used, with a warning;
- when `origin` can't be reached, Treeyard uses what is already there, with a warning.

## Pull requests from forks

A fork's branch isn't on `origin`.
For a pull request from a fork, Treeyard fetches the pull request's head into `refs/remotes/pr/<number>` and checks it out detached in that repo.
Its commits count as pushed, so removing the workspace doesn't warn about them.

::: danger Code from a fork
Starting the stack builds and runs the fork's code on your machine.
`ty review` warns about this; read the diff before you start the stack, or create the workspace with `--no-start`.
:::

## The GitHub CLI

Treeyard reads pull requests through the [GitHub CLI](https://cli.github.com/) (`gh`), signed in with `gh auth login`.
It passes `origin`'s repository to `gh`, so it reads the repository Treeyard fetches from even when `gh` defaults to another remote.

With `gh`, a link or a number gives the pull request's branch, title, base, checks and review state, and Treeyard looks for the same branch in every repo.

Without `gh`:

- a branch name or branch link works as before, without pull request details;
- a pull request link or number checks out that one pull request, detached at its head, in its own repo only, and `ty review` warns that it can't look for the branch in other repos;
- `ty pulls` and the pull request list in the web UI aren't available.

When `gh` is installed but can't read a pull request, Treeyard checks it out by number in the same way and says why.

## List open pull requests

```sh
ty pulls
ty pulls --json
```

`ty pulls` lists the open pull requests of the root and every repo, newest first, one line per branch: the branch, the pull requests that share it (such as `root#40 api#12`), the title, its labels, and the workspace that already has it.
Pull requests from forks get a line each.
It needs `gh`; a repo that `gh` can't read shows a warning and the others are still listed.

### Filter the list

```sh
ty pulls --repo api --ready
ty pulls --review not-mine --mine requested
ty pulls --label bug --draft
```

Filters combine, and a branch is listed when at least one of its pull requests passes all of them.

| Filter | Keeps |
| --- | --- |
| `--repo <name>` | Pull requests of one repo; `root` is the main repo |
| `--label <label>` | Pull requests with that label, in any case |
| `--review mine` | Pull requests you already reviewed |
| `--review not-mine` | Pull requests you haven't reviewed yet, your own excluded |
| `--review pending` | Pull requests that are neither approved nor sent back |
| `--review approved`, `--review changes-requested` | Pull requests with that review decision |
| `--mine assigned` | Pull requests assigned to you |
| `--mine requested` | Pull requests that ask for your review |
| `--mine author` | Pull requests you opened |
| `--mine` | Any of the three above |
| `--draft`, `--ready` | Only drafts, or only pull requests ready for review |

"You" is the account `gh` is signed in with.

## Update after the author pushes

```sh
ty pull SHOP-142
```

`ty pull` brings a workspace up to date with what was pushed, fast-forward only, and prints one line per repo:

| Result | Meaning |
| --- | --- |
| `3 new commits` | The branch moved forward |
| `up to date` | Nothing new |
| `no upstream branch` | The local branch doesn't track a remote branch |
| `detached, left as it is` | Detached at a base, not at a pushed branch |
| `history was rewritten; now at the new head` | The author force-pushed; the detached worktree moved to the new head |
| a git error | The branch can't be fast-forwarded, for example because it has your own commits |

A detached checkout of a branch or of a fork's pull request is fetched again and moved to the new head.
When the author rewrote the history, Treeyard follows it only when the worktree is still at the old head and has no uncommitted changes, so nothing of yours is lost.
`ty pull` exits with status 1 when any repo failed.

Restart the stack afterwards when the change needs it, for example with `ty start <KEY>`.

## In the web UI

### The Pull requests view

Press `R`, or choose Pull requests in the sidebar, to list the open pull requests of every repo, one entry per branch.
Selecting one shows a table of its pull requests per repo (target branch, checks, review state, author, and draft or fork), then the description, the changed files and the diff.
A long diff is cut short, with a link to the rest on GitHub.

- **Create workspace…** opens the New workspace dialog with the change filled in.
- **Open workspace** appears instead when a workspace already has the branch.
- **From link…** opens the dialog for a link or branch that isn't in the list.
- **Reload** asks `gh` again.

The filters above the list narrow it by repo, label, review (not reviewed by me, reviewed by me, awaiting decision, approved, changes requested), whose it is (involving me, assigned to me, my review requested, opened by me), and draft or ready.
They work like the `ty pulls` filters, apply at once, and are remembered per project in this browser.
**Clear** removes them all.

Without `gh`, the view explains how to install it and that a pasted link or branch name still works.

### The From field

The New workspace dialog starts with a From field.
Paste a pull request link or a branch name (pasting starts the search, as do Enter and Find), and Treeyard fills in the dialog as `ty review` would:

- the title and the ticket key;
- each repo that has the branch, ticked, with its branch and base;
- repos without the branch, unticked; tick one to include it detached at its base.

The message under the field lists where the branch was found, links the pull requests, and shows the warnings, such as a fork or a branch checked out elsewhere.
When a workspace already has the branch, it offers to open it.
Change anything you like, then create the workspace as usual.

The command menu (`⌘K` or `Ctrl K`) has the same as Review a pull request or branch….

### Pull and Fetch

On a workspace's page, the Branches panel has **Pull**, which runs `ty pull`, and **Fetch**, which runs `ty fetch`.
