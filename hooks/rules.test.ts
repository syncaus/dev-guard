import { expect, test } from 'claude-code/testing'
import { check, RULES, type Condition } from './rules'

const NONE = new Set<Condition>()
const STUB = new Set<Condition>(['python-is-store-stub'])

// [规则 id 或 null（放行）, 工具, 命令, 前提]
const CASES: Array<[string | null, 'Bash' | 'PowerShell', string, Set<Condition>?]> = [
  // push-pipe
  ['push-pipe', 'Bash', 'git push origin HEAD:main 2>&1 | tail -2 && git push aliyun HEAD:main'],
  ['push-pipe', 'Bash', 'cd x && git push origin --delete a b 2>&1 | grep -E err'],
  ['push-pipe', 'Bash', 'git -C ../repo push origin HEAD | tail -1'],
  ['push-pipe', 'Bash', 'git push origin HEAD &> /dev/null | cat'],
  [null, 'Bash', 'git push origin HEAD:main && git push aliyun HEAD:main'],
  [null, 'Bash', 'git push origin HEAD:main 2>&1 && git log | head'],
  [null, 'Bash', 'git push origin HEAD || echo fail'],
  [null, 'Bash', 'set -o pipefail; git push origin HEAD | tail -1'],
  [null, 'Bash', 'git push origin main; git log | head'],
  [null, 'Bash', 'node hooks/block-git-push-pipe.mjs < x.json | cut -c1-90'],
  [null, 'PowerShell', 'git push origin main | Select-Object -Last 2'],
  // add-all
  ['add-all', 'Bash', 'git add -A'],
  ['add-all', 'Bash', 'git add .'],
  ['add-all', 'PowerShell', 'git add --all; git commit -m x'],
  ['add-all', 'Bash', 'git add src/a.ts . && git commit -m x'],
  [null, 'Bash', 'git add src/a.ts ./b.ts'],
  [null, 'Bash', 'git add .gitignore .claude/settings.json'],
  // no-verify
  ['no-verify', 'Bash', 'git commit -m "x" --no-verify'],
  ['no-verify', 'PowerShell', 'git push --no-verify origin main'],
  [null, 'Bash', 'git commit -m "说明 --no-verify 不许用"'.replace(' --no-verify', '')],
  // checkout-dir
  ['checkout-dir', 'Bash', 'git checkout -- .'],
  ['checkout-dir', 'Bash', 'git checkout -- apps/web/'],
  ['checkout-dir', 'Bash', 'git restore .'],
  [null, 'Bash', 'git checkout -- pnpm-lock.yaml'],
  [null, 'Bash', 'git checkout -b fix-1 origin/main'],
  [null, 'Bash', 'git checkout main'],
  // rerun-full
  ['rerun-full', 'Bash', 'gh run rerun 123456789'],
  [null, 'Bash', 'gh run rerun 123456789 --failed'],
  [null, 'Bash', 'gh run rerun --job 123'],
  // bare-python（只在 python 是商店占位程序时生效）
  ['bare-python', 'Bash', 'python -c "print(1)"', STUB],
  ['bare-python', 'Bash', "cd x && python - <<'EOF'", STUB],
  [null, 'Bash', 'python -c "print(1)"', NONE],
  [null, 'Bash', 'backend/venv/Scripts/python.exe -m pytest', STUB],
  [null, 'PowerShell', 'python -c "print(1)"', STUB],
]

test('规则表：该拦的拦、不该拦的放', () => {
  for (const [want, tool, command, conds] of CASES) {
    expect([command, check(tool, command, conds ?? NONE)?.id ?? null]).toEqual([command, want])
  }
})

test('每条规则都至少有一个该拦的例子（新规则不能没测试就进表）', () => {
  const covered = new Set(CASES.map(c => c[0]).filter(Boolean))
  expect(RULES.filter(r => !covered.has(r.id)).map(r => r.id)).toEqual([])
})

test('经引擎调用：命中规则的命令被拒，拒绝信息带规则 id；其余照常执行', async ($, on) => {
  const ran: string[] = []
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    ran.push(e.command)
    return { result: { stdout: 'ok', stderr: '', interrupted: false } } as never
  })
  const denied = await $.tool.call({ tool: 'Bash', command: 'git add -A' })
  expect(String(denied.deny)).toContain('[add-all]')
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  expect(ran).toEqual(['git status'])
})
