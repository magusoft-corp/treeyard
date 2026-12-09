---
layout: home

hero:
  name: Treeyard
  text: A checkout and a stack for every task
  tagline: One set of git worktrees and one isolated Docker Compose stack per task, created and removed in one step.
  image:
    src: /logo.svg
    alt: Treeyard
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: What is Treeyard?
      link: /guide/what-is-treeyard
    - theme: alt
      text: Download
      link: https://github.com/magusoft-corp/treeyard/releases

features:
  - title: Start a task without stopping the current one
    details: Your main checkout and main stack keep running while a new workspace gets its own worktrees, containers, volumes and ports.
    link: /guide/workspaces
  - title: Review a pull request in one step
    details: Paste a pull request link or a branch name; every repo that has the branch is checked out, with its own seeded stack.
    link: /guide/reviewing-pull-requests
  - title: Tests against their own database
    details: Each workspace runs its tests, checks and named commands in its own stack, with seeded data restored from shared snapshots.
    link: /guide/tests-and-commands
  - title: Give AI agents their own workspaces
    details: Treeyard is an MCP server, so Claude Code, Codex, Cursor and other agents create, test and remove workspaces of their own.
    link: /guide/ai-agents
  - title: One machine, many computers
    details: Run the stacks on a strong machine and work with them from a laptop on the same network.
    link: /guide/network-access
  - title: Install without Node.js
    details: The desktop app for Linux and macOS brings its own ty command; it needs only Git and Docker.
    link: /guide/desktop-app
---

<div class="vp-doc" style="max-width: 1152px; margin: 48px auto 0; padding: 0 24px;">

![The Treeyard web UI with four workspaces of the example shop project](./images/hero.png)

</div>
