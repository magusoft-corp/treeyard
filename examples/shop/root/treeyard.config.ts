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
      api: { ports: { API_PORT: 1 }, http: 'API_PORT', memory: 0.1, host: { run: ['node', 'server.js'], repo: 'api' } },
      web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT', memory: 0.1 },
      cache: { ports: { CACHE_PORT: 79 }, memory: 0.05 },
      worker: { optional: 'Background worker', memory: 0.05 },
    },
  },
  images: {
    api: { dockerfile: 'services/api/Dockerfile', inputs: ['services/api/package.json'], env: 'API_IMAGE' },
  },
  files: [{ template: 'config/local.env.tpl', target: 'config/local.env' }],
  test: { service: 'api', run: ['node', '--test'] },
  seed: [{ service: 'api', run: ['node', 'seed.js'] }],
  limits: { memoryPerStack: 0.5 },
  tracker: 'https://tracker.example.com/browse/{key}',
});
