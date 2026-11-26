import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const launcher = readFileSync(new URL('../../启动 ElectrochemMaster.cmd', import.meta.url), 'utf8');
const script = readFileSync(new URL('../../scripts/start-electrochemmaster.ps1', import.meta.url), 'utf8');

describe('ElectrochemMaster one-click launcher', () => {
  it('runs the project launcher from the repository directory', () => {
    expect(launcher).toContain('start-electrochemmaster.ps1');
    expect(launcher).toContain('%~dp0');
  });

  it('prefers the native desktop binary and falls back to local server cleanly', () => {
    expect(script).toContain('electrochemmaster.exe');
    expect(script).toContain('127.0.0.1');
    expect(script).toContain('$port = 1420');
    expect(script).toContain('Start-Process -FilePath $url');
    expect(script).toContain('npm.cmd');
  });
});
