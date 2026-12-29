/**
 * GRAPHCALL_MCP_TOOLS allowlist — lets an operator (or an A/B harness) trim the
 * exposed MCP tool surface without touching the client config. Inert when unset.
 * Filtering happens in ListTools (getTools) and is enforced again on execute().
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ToolHandler } from '../src/mcp/tools';
import { GraphCall } from '../src';

const ENV = 'GRAPHCALL_MCP_TOOLS';

describe('GRAPHCALL_MCP_TOOLS allowlist', () => {
  const original = process.env[ENV];
  afterEach(() => {
    if (original === undefined) delete process.env[ENV];
    else process.env[ENV] = original;
  });

  const listed = () => new ToolHandler(null).getTools().map(t => t.name).sort();

  it('exposes ONLY graphcall_explore by default when unset', () => {
    delete process.env[ENV];
    // The default set (see DEFAULT_MCP_TOOLS) is pared to explore alone — the one
    // tool that earns its place (verbatim source grouped by file).
    // node/search/callers/callees/impact/files/status stay defined and executable
    // but unlisted; GRAPHCALL_MCP_TOOLS re-enables them.
    expect(listed()).toEqual(['graphcall_explore']);
  });

  it('re-enables an unlisted tool via the allowlist (impact)', () => {
    process.env[ENV] = 'explore,impact';
    expect(listed()).toEqual(['graphcall_explore', 'graphcall_impact']);
  });

  it('filters ListTools to the allowlisted short names', () => {
    process.env[ENV] = 'explore,search,node';
    expect(listed()).toEqual(['graphcall_explore', 'graphcall_node', 'graphcall_search']);
  });

  it('accepts fully-qualified graphcall_ names and ignores whitespace', () => {
    process.env[ENV] = ' graphcall_explore , search ';
    expect(listed()).toEqual(['graphcall_explore', 'graphcall_search']);
  });

  it('treats an empty/whitespace value as unset (default surface)', () => {
    process.env[ENV] = '   ';
    expect(listed()).toEqual(['graphcall_explore']);
  });

  it('rejects a disabled tool on execute (defense in depth)', async () => {
    process.env[ENV] = 'node';
    const res = await new ToolHandler(null).execute('graphcall_explore', {});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/disabled via GRAPHCALL_MCP_TOOLS/);
  });

  it('lets an allowlisted tool past the guard', async () => {
    process.env[ENV] = 'search';
    // No GraphCall attached, so it fails *after* the allowlist guard — the
    // "disabled" message must NOT appear, proving the guard passed it through.
    const res = await new ToolHandler(null).execute('graphcall_search', { query: 'x' });
    expect(res.content[0].text).not.toMatch(/disabled via GRAPHCALL_MCP_TOOLS/);
  });
});

describe('GRAPHCALL_MCP_TOOLS allowlist on a small indexed repo (#3462)', () => {
  // A one-file project sits far under the small-repo threshold, so the
  // small-repo gate in getTools() is in play.
  let tempDir: string;
  let cg: GraphCall;
  const original = process.env[ENV];

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcall-allowlist-'));
    fs.writeFileSync(
      path.join(tempDir, 'pay.ts'),
      'export function processPayment(amount: number): boolean { return amount > 0; }\n'
    );
    cg = await GraphCall.init(tempDir, { index: true });
  });

  afterEach(() => {
    cg.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (original === undefined) delete process.env[ENV];
    else process.env[ENV] = original;
  });

  const listed = () => new ToolHandler(cg).getTools().map(t => t.name).sort();

  it('lists every explicitly allowlisted tool, even ones outside the small-repo set', () => {
    process.env[ENV] = 'search,callers,callees,impact';
    expect(listed()).toEqual([
      'graphcall_callees',
      'graphcall_callers',
      'graphcall_impact',
      'graphcall_search',
    ]);
  });

  it('shows only the default surface when no allowlist is set', () => {
    delete process.env[ENV];
    expect(listed()).toEqual(['graphcall_explore']);
  });
});
