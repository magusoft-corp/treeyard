import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// No test may read or change the real AI agents' settings (~/.claude.json, ~/.codex/config.toml…).
process.env.TREEYARD_AGENTS_HOME ??= mkdtempSync(join(tmpdir(), 'ty-agents-home-'));
