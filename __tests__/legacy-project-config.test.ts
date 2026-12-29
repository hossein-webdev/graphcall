import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { addIncludeIgnoredPatterns, clearProjectConfigCache, loadExcludePatterns } from '../src/project-config';

describe('codegraph.json fallback', () => {
  let dir = '';
  afterEach(() => { clearProjectConfigCache(); fs.rmSync(dir, { recursive: true, force: true }); });
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));

  it('is read only until there is a graphcall.json', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-legacy-'));
    write('codegraph.json', { exclude: ['old/'] });
    expect(loadExcludePatterns(dir)).toEqual(['old/']);
    write('graphcall.json', { exclude: ['new/'] });
    expect(loadExcludePatterns(dir)).toEqual(['new/']);
  });

  it('keeps the old settings when a graphcall.json is first written', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-legacy-'));
    write('codegraph.json', { exclude: ['old/'] });
    addIncludeIgnoredPatterns(dir, ['child/']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'graphcall.json'), 'utf8'))).toEqual({ exclude: ['old/'], includeIgnored: ['child/'] });
  });
});
