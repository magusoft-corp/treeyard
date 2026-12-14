import { describe, expect, it } from 'vitest';
import { newConfigText } from '../../src/core/setup.js';
import { evalConfig } from '../../src/core/config.js';

describe('new project config', () => {
  it('writes a readable config that loads', async () => {
    const text = newConfigText({
      name: 'billing',
      base: 'main',
      repos: { api: { path: 'services/api', services: ['api'] } },
      compose: { files: ['docker-compose.yml'], services: { api: { ports: { API_PORT: 1 }, http: 'API_PORT' }, cache: { optional: "it's cache" } } },
    });
    expect(text).toContain("  name: 'billing',");
    expect(text).toContain("api: { path: 'services/api', services: ['api'] },");
    const c = await evalConfig(text, '/tmp/treeyard.config.ts');
    expect(c.compose?.services?.cache.optional).toBe("it's cache");
    expect(c.repos?.api.services).toEqual(['api']);
  });
});
