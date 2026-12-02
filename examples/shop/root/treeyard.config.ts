import { defineConfig } from 'treeyard';

export default defineConfig({
  name: 'shop',
  base: 'main',
  repos: {
    api: {
      path: 'services/api',
      services: ['api'],
      checks: {
        lint: { service: 'api', run: ['node', '--check', 'server.js'] },
        test: { service: 'api', run: ['node', '--test'] },
      },
    },
    web: {
      path: 'services/web',
      services: ['web'],
      checks: {
        lint: { repo: 'web', run: ['node', '--check', 'server.js'] },
      },
    },
  },
  compose: {
    files: ['docker-compose.treeyard.yml'],
    services: {
      api: { ports: { API_PORT: 1, API_DEBUG_PORT: 29 }, http: 'API_PORT', memory: 0.1, host: { run: ['node', 'server.js'], repo: 'api', env: { PORT: '{{API_PORT}}', HOST: '127.0.0.1', REDIS_URL: 'redis://127.0.0.1:{{CACHE_PORT}}' } } },
      web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT', memory: 0.1 },
      cache: { ports: { CACHE_PORT: 79 }, memory: 0.05 },
      worker: { optional: 'Background worker', memory: 0.05 },
    },
  },
  images: {
    api: { dockerfile: 'services/api/Dockerfile', inputs: ['services/api/package.json'], env: 'API_IMAGE' },
  },
  files: [{ template: 'config/local.env.tpl', target: 'config/local.env' }],
  commands: {
    test: { service: 'api', run: ['node', '--test'], description: 'API tests; pass a file to run one' },
    seed: { service: 'api', run: ['node', 'seed.js'], description: 'Reset the greeting and the visit counter' },
    visits: { repo: 'web', run: ['node', '-e', "fetch('http://127.0.0.1:{{WEB_PORT}}/api/visits').then((r) => r.text()).then(console.log)"], description: 'Ask the web app for the visit counter' },
    verify: { steps: ['seed', 'test'], description: 'Seed, then run every test' },
  },
  snapshots: {
    cache: { service: 'cache', volume: 'cache-data', inputs: ['services/api/seed.js'] },
  },
  debug: [{ name: 'Attach to api', type: 'node', port: 'API_DEBUG_PORT', extra: { localRoot: '${workspaceFolder}/services/api', remoteRoot: '/app' } }],
  limits: { memoryPerStack: 0.5 },
  tracker: 'https://tracker.example.com/browse/{key}',
});
