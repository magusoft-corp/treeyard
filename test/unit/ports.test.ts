import { describe, expect, it } from 'vitest';
import { assignPorts, block, canBind, EPHEMERAL_START, firstFreeSlot, MAX_SLOT, nextFreeInBlock, slotOfPort } from '../../src/core/ports.js';
import { createServer } from 'node:net';

describe('port blocks', () => {
  it('gives each slot 100 ports at 20000 + slot × 100', () => {
    expect(block(1)).toEqual({ slot: 1, lo: 20100, hi: 20199 });
    expect(block(42)).toEqual({ slot: 42, lo: 24200, hi: 24299 });
  });

  it('keeps every block below the ephemeral range', () => {
    expect(block(MAX_SLOT).hi).toBeLessThan(EPHEMERAL_START);
    expect(() => block(MAX_SLOT + 1)).toThrow(/outside/);
    expect(() => block(0)).toThrow();
  });

  it('maps a port back to its slot', () => {
    expect(slotOfPort(20230)).toBe(2);
    expect(slotOfPort(3000)).toBeNull();
    expect(slotOfPort(40000)).toBeNull();
  });

  it('takes the first free slot', () => {
    expect(firstFreeSlot([])).toBe(1);
    expect(firstFreeSlot([1, 2, 4])).toBe(3);
    expect(() => firstFreeSlot(Array.from({ length: MAX_SLOT }, (_, i) => i + 1))).toThrow(/All/);
  });

  it('assigns ports by offset and honours overrides inside the block only', () => {
    expect(assignPorts(2, { API_PORT: 1, DB_PORT: 6 })).toEqual({ API_PORT: 20201, DB_PORT: 20206 });
    expect(assignPorts(2, { API_PORT: 1 }, { API_PORT: 20250 })).toEqual({ API_PORT: 20250 });
    expect(assignPorts(2, { API_PORT: 1 }, { API_PORT: 30000 })).toEqual({ API_PORT: 20201 });
  });

  it('finds the next free port, skipping declared offsets', () => {
    expect(nextFreeInBlock(1, [20101, 20102], [1, 2, 3])).toBe(20104);
    expect(nextFreeInBlock(1, Array.from({ length: 100 }, (_, i) => 20100 + i))).toBeNull();
  });

  it('detects a port another process holds', async () => {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const port = (s.address() as { port: number }).port;
    expect(await canBind(port)).toBe(false);
    await new Promise<void>((r) => s.close(() => r()));
    expect(await canBind(port)).toBe(true);
  });
});
