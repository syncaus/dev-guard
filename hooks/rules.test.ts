import { expect, test } from 'claude-code/testing'
import { check, RULES, type Condition } from './rules'

const NONE = new Set<Condition>()
const STUB = new Set<Condition>(['python-is-store-stub'])
const WIN = new Set<Condition>(['windows'])
const LONG = 'x'.repeat(8000)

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
  // exit-after-pipe
  ['exit-after-pipe', 'Bash', 'npx tsc --noEmit 2>&1 | head -20; echo "exit=$?"'],
  ['exit-after-pipe', 'Bash', 'pytest -q | tail -5 && echo $?'],
  [null, 'Bash', 'npx tsc --noEmit > /tmp/tsc.log 2>&1; echo "exit=$?"'],
  [null, 'Bash', 'npx tsc --noEmit 2>&1 | head -20; echo "exit=${PIPESTATUS[0]}"'],
  [null, 'Bash', 'set -o pipefail; pytest | tail -5; echo $?'],
  [null, 'Bash', 'make || true; echo $?'],
  // ps-text-write / ps-text-write-bash
  ['ps-text-write', 'PowerShell', '(Get-Content a.md -Raw) -replace "x","y" | Set-Content a.md -Encoding utf8'],
  ['ps-text-write', 'PowerShell', '"hi" | Out-File notes.txt'],
  [null, 'PowerShell', 'Get-Content a.md -TotalCount 5'],
  ['ps-text-write-bash', 'Bash', 'powershell -c "Get-Content a.md | Set-Content b.md"'],
  [null, 'Bash', 'grep -n Set-Content docs/notes.md'],
  // psql-c-cjk（只在 Windows）
  ['psql-c-cjk', 'Bash', `psql -U app -d app -c "UPDATE t SET title='追踪矩阵' WHERE id=1"`, WIN],
  [null, 'Bash', `psql -U app -d app -c "UPDATE t SET title='追踪矩阵' WHERE id=1"`, NONE],
  [null, 'Bash', 'psql -U app -d app -c "SELECT count(*) FROM t"', WIN],
  [null, 'Bash', 'psql -U app -d app -f fix.sql', WIN],
  // heredoc-backslash（只在 Windows）
  ['heredoc-backslash', 'Bash', "cat > re.ts <<'EOF'\nexport const R = /a\\\\b/\nEOF", WIN],
  ['heredoc-backslash', 'Bash', "python - <<'EOF'\nprint('a\\nb')\nEOF", WIN],
  [null, 'Bash', "git commit -q -F - <<'EOF'\n说明第一行\n\n说明第二行\nEOF", WIN],
  [null, 'Bash', "cat > re.ts <<'EOF'\nexport const R = /a\\\\b/\nEOF", NONE],
  // heredoc-too-long（只在 Windows）
  ['heredoc-too-long', 'Bash', `cat > big.txt <<'EOF'\n${LONG}\nEOF`, WIN],
  [null, 'Bash', `echo ${LONG}`, WIN],
  [null, 'Bash', "cat > small.txt <<'EOF'\nhello\nEOF", WIN],
  // remote-pgrep-f
  ['remote-pgrep-f', 'Bash', `ssh root@host 'while pgrep -f "deploy.sh"; do sleep 5; done'`],
  ['remote-pgrep-f', 'Bash', `ssh -i key root@host "pkill -f probe2"`],
  [null, 'Bash', `ssh root@host 'while kill -0 4242 2>/dev/null; do sleep 20; done'`],
  [null, 'Bash', 'pgrep -f vitest'],
  // docker-exec-no-i
  ['docker-exec-no-i', 'Bash', "docker exec pg psql -U app <<'SQL'\nSELECT 1;\nSQL"],
  ['docker-exec-no-i', 'Bash', 'cat fix.sql | docker exec pg psql -U app'],
  ['docker-exec-no-i', 'Bash', 'docker exec pg psql -U app < fix.sql'],
  [null, 'Bash', "docker exec -i pg psql -U app <<'SQL'\nSELECT 1;\nSQL"],
  [null, 'Bash', 'cat fix.sql | docker exec -i pg psql -U app'],
  [null, 'Bash', 'docker exec pg psql -U app -c "SELECT 1"'],
  // git-archive-crlf（只在 Windows）
  ['git-archive-crlf', 'Bash', 'git archive --format=tar.gz -o out.tar.gz HEAD', WIN],
  [null, 'Bash', 'git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz -o out.tar.gz HEAD', WIN],
  [null, 'Bash', 'git archive --format=tar.gz -o out.tar.gz HEAD', NONE],
  // rebase-then-push
  ['rebase-then-push', 'Bash', 'git pull --rebase --autostash origin main; git push origin HEAD:main'],
  ['rebase-then-push', 'Bash', 'git rebase origin/main; git push -f origin fix-1'],
  [null, 'Bash', 'git pull -q --rebase origin main && git push -q origin HEAD:main'],
  [null, 'Bash', 'if git pull -q --rebase origin main; then git push origin HEAD:main; else echo REBASE_FAILED; fi'],
  // if-cond-pipe
  ['if-cond-pipe', 'Bash', 'if git pull --rebase origin main 2>&1 | tail -1; then git push origin HEAD:main; fi'],
  ['if-cond-pipe', 'Bash', 'while git fetch origin | grep -q x; do sleep 5; done'],
  [null, 'Bash', 'if git pull -q --rebase origin main; then git push origin HEAD:main; fi'],
  [null, 'Bash', 'if git diff --quiet || false; then echo clean; fi'],
  [null, 'Bash', 'if echo "$out" | grep -q ok; then echo yes; fi'],
  // push-then-continue
  ['push-then-continue', 'Bash', 'git push -q origin HEAD:main; git push aliyun HEAD:main'],
  ['push-then-continue', 'Bash', 'git push origin HEAD:main; python scripts/claim.py done task-1'],
  ['push-then-continue', 'Bash', 'git push origin HEAD:main; git worktree remove ../repo-r1; git branch -d r1'],
  [null, 'Bash', 'git push -q origin HEAD:main; echo "push exit $?"; git log -1 --oneline'],
  [null, 'Bash', 'git push origin HEAD:main && python scripts/claim.py done task-1'],
  [null, 'Bash', 'if git push origin HEAD:main; then python scripts/claim.py done task-1; fi'],
  // reset-hard-undo
  ['reset-hard-undo', 'Bash', 'git reset --hard HEAD~1'],
  ['reset-hard-undo', 'PowerShell', 'git reset HEAD^ --hard'],
  [null, 'Bash', 'git reset --soft HEAD~1'],
  [null, 'Bash', 'git reset --hard origin/main'],
  // closing-keyword-negated
  ['closing-keyword-negated', 'Bash', 'git commit -m "临时绕过（Fixes #676 待改回后关闭，本提交不关）"'],
  ['closing-keyword-negated', 'Bash', 'git commit -m "workaround, closes #12 later, do not close yet"'],
  [null, 'Bash', 'git commit -m "修复导出（Fixes #676）"'],
  [null, 'Bash', 'git commit -m "临时绕过，不关单（见 #676）"'],
  // remote-compose-up
  ['remote-compose-up', 'Bash', `ssh -i key root@host "cd /opt/app && docker compose up -d grafana backup"`],
  ['remote-compose-up', 'Bash', `ssh root@host 'docker compose up -d --remove-orphans'`],
  [null, 'Bash', `ssh root@host 'cd /opt/app && docker compose up -d --no-deps grafana'`],
  [null, 'Bash', `ssh root@host 'docker compose up -d --dry-run grafana'`],
  [null, 'Bash', 'docker compose up -d'],
  [null, 'Bash', `ssh root@host 'docker compose ps'`],
  // dq-backtick
  ['dq-backtick', 'Bash', 'node -e "const s = `x`; console.log(s)"'],
  ['dq-backtick', 'Bash', 'backend/venv/Scripts/python.exe -c "print(\'`a`\')"'],
  ['dq-backtick', 'Bash', 'git commit -q -m "docs: 订正 `foo.ts::bar`"'],
  [null, 'Bash', "node -e 'const s = `x`; console.log(s)'"],
  [null, 'Bash', 'node -e "console.log(\\`x\\`)"'],
  [null, 'Bash', 'node -e "console.log(1)" && echo `date`'],
  // quotepath-pipe
  ['quotepath-pipe', 'Bash', 'git diff --name-only base..HEAD | while read f; do grep -q "$f" docs/m.md && echo "$f"; done'],
  ['quotepath-pipe', 'Bash', 'git grep -l TODO | xargs wc -l'],
  [null, 'Bash', 'git -c core.quotepath=false diff --name-only base..HEAD | while read f; do echo "$f"; done'],
  [null, 'Bash', 'git diff --name-only base..HEAD | head -20'],
  [null, 'Bash', 'git ls-files -z | xargs -0 wc -l'],
  // msys-ref-path（只在 Windows）
  ['msys-ref-path', 'Bash', 'git show origin/main:.relay/sets/a.json | node x.mjs', WIN],
  [null, 'Bash', 'MSYS_NO_PATHCONV=1 git show origin/main:.relay/sets/a.json', WIN],
  [null, 'Bash', 'export MSYS_NO_PATHCONV=1; git show origin/main:docs/a.md', WIN],
  [null, 'Bash', 'git show HEAD:docs/a.md', WIN],
  [null, 'Bash', 'git show origin/main:.relay/sets/a.json', NONE],
  // py-stdin-cjk（只在 Windows）
  ['py-stdin-cjk', 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\ns = open('a.md', encoding='utf-8').read()\nprint('锚点' in s)\nEOF", WIN],
  [null, 'Bash', "PYTHONUTF8=1 backend/venv/Scripts/python.exe - <<'EOF'\nprint('锚点')\nEOF", WIN],
  [null, 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\nprint('anchor')\nEOF", WIN],
  [null, 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\nprint('锚点')\nEOF", NONE],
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
