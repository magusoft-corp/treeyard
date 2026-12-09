import { defineConfig } from 'vitepress';

const repo = 'https://github.com/magusoft-corp/treeyard';

export default defineConfig({
  title: 'Treeyard',
  description: 'One git worktree set and one isolated Docker Compose stack per task, created and removed in one step.',
  base: '/treeyard/',
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ['node_modules/**', 'prototype.html'],
  // The specification links to its clickable prototype, which the site does not serve.
  ignoreDeadLinks: [/prototype/],
  markdown: {
    // Treeyard's own {{VAR}} placeholders appear in inline code all over the docs; keep Vue from reading them as expressions.
    config(md) {
      const inline = md.renderer.rules.code_inline!;
      md.renderer.rules.code_inline = (tokens, idx, options, env, self) => inline(tokens, idx, options, env, self).replace(/^<code/, '<code v-pre');
    },
  },
  head: [['link', { rel: 'icon', href: '/treeyard/logo.svg', type: 'image/svg+xml' }]],
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Guide', link: '/guide/what-is-treeyard', activeMatch: '/guide/' },
      { text: 'Reference', link: '/reference/cli', activeMatch: '/reference/' },
      { text: 'Concepts', link: '/concepts/how-it-works', activeMatch: '/concepts/' },
      { text: 'Download', link: `${repo}/releases` },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Introduction',
          items: [
            { text: 'What is Treeyard?', link: '/guide/what-is-treeyard' },
            { text: 'Installation', link: '/guide/installation' },
            { text: 'Desktop app', link: '/guide/desktop-app' },
            { text: 'Getting started', link: '/guide/getting-started' },
            { text: 'Setting up a project', link: '/guide/setting-up-a-project' },
          ],
        },
        {
          text: 'Daily work',
          items: [
            { text: 'Workspaces', link: '/guide/workspaces' },
            { text: 'Reviewing pull requests', link: '/guide/reviewing-pull-requests' },
            { text: 'Tests and commands', link: '/guide/tests-and-commands' },
            { text: 'Services and ports', link: '/guide/services-and-ports' },
            { text: 'The web UI', link: '/guide/web-ui' },
            { text: 'AI agents', link: '/guide/ai-agents' },
          ],
        },
        {
          text: 'Running Treeyard',
          items: [
            { text: 'Machine service', link: '/guide/machine-service' },
            { text: 'Network access', link: '/guide/network-access' },
            { text: 'Caches and housekeeping', link: '/guide/housekeeping-and-caches' },
            { text: 'Updating', link: '/guide/updating' },
            { text: 'Troubleshooting', link: '/guide/troubleshooting' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'Command line', link: '/reference/cli' },
            { text: 'Configuration file', link: '/reference/configuration' },
            { text: 'Compose file rules', link: '/reference/compose-file' },
            { text: 'Environment variables', link: '/reference/environment' },
            { text: 'MCP tools', link: '/reference/mcp' },
            { text: 'Files and settings', link: '/reference/files' },
          ],
        },
      ],
      '/concepts/': [
        {
          text: 'Concepts',
          items: [
            { text: 'How it works', link: '/concepts/how-it-works' },
            { text: 'Security', link: '/concepts/security' },
            { text: 'Design decisions', link: '/concepts/decisions' },
          ],
        },
        {
          text: 'Contributing',
          items: [
            { text: 'Development', link: '/contributing/development' },
            { text: 'Specification', link: '/contributing/spec' },
            { text: 'Spec coverage', link: '/contributing/spec-coverage' },
            { text: 'Nested worktrees spike', link: '/contributing/spike-nested-worktrees' },
          ],
        },
      ],
      '/contributing/': [
        {
          text: 'Contributing',
          items: [
            { text: 'Development', link: '/contributing/development' },
            { text: 'Specification', link: '/contributing/spec' },
            { text: 'Spec coverage', link: '/contributing/spec-coverage' },
            { text: 'Nested worktrees spike', link: '/contributing/spike-nested-worktrees' },
          ],
        },
      ],
    },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: `${repo}/edit/master/docs/:path`, text: 'Edit this page on GitHub' },
    search: { provider: 'local' },
    outline: [2, 3],
    footer: { message: 'Released under the GPL-3.0 license.', copyright: 'Copyright © Magusoft' },
  },
});
