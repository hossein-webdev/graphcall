import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { GraphCall } from '../src';

let dir = '';
let cg: GraphCall | null = null;
afterEach(() => {
  cg?.close();
  cg = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function index(files: Record<string, string>): Promise<GraphCall> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-attr-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  cg = GraphCall.initSync(dir);
  await cg.indexAll();
  return cg;
}

const callersOf = (g: GraphCall, name: string): string[] => {
  const target = g.getNodesByName(name).find((n) => n.filePath === 'app/settings.py')!;
  return g.getCallers(target.id).map((c) => c.node.name).sort();
};

describe('a Python module constant read through its module', () => {
  it('counts reads and patches, and not a local of the same name', async () => {
    const g = await index({
      'app/__init__.py': '',
      'app/settings.py': 'FEATURE_X = True\n',
      'app/cart.py': 'from app import settings\n\ndef total():\n    return 1 if settings.FEATURE_X else 0\n',
      'app/order.py': 'import app.settings\n\ndef ship():\n    return app.settings.FEATURE_X\n',
      'app/other.py': 'from app import settings\n\ndef local(settings):\n    return settings.FEATURE_X\n\ndef log():\n    print("settings.FEATURE_X is off")\n',
      'tests/test_cart.py': 'from unittest.mock import patch\n\ndef test_off():\n    with patch("app.settings.FEATURE_X", False):\n        pass\n',
      'tests/test_order.py': 'from app import settings\n\ndef test_on(monkeypatch):\n    monkeypatch.setattr(settings, "FEATURE_X", True)\n',
    });
    expect(callersOf(g, 'FEATURE_X').filter((n) => !n.endsWith('.py'))).toEqual(['ship', 'test_off', 'test_on', 'total']);
  });
});
