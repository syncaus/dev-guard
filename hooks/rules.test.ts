import { expect, test } from 'claude-code/testing'
import { check, hitContext, RULES, stripHeredocs, stripQuotes, type Condition } from './rules'
import { formatDenial, logDenial } from './denylog'

const NONE = new Set<Condition>()
const STUB = new Set<Condition>(['python-is-store-stub'])
const WIN = new Set<Condition>(['windows'])
const GBK = new Set<Condition>(['windows', 'py-stdin-not-utf8'])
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
  // #5 放行：管道后接的最后一条命令只报 ${PIPESTATUS[0]}；引号、注释里的 git push 不是命令
  [null, 'Bash', 'git push origin HEAD:main 2>&1 | tail -5; echo push_exit=${PIPESTATUS[0]}'],
  [null, 'Bash', 'git push origin HEAD 2>&1 | grep -v remote | tail -3; echo "push exit ${PIPESTATUS[0]}"'],
  [null, 'Bash', 'git push origin HEAD |& tail -1\necho "$PIPESTATUS"\n'],
  [null, 'Bash', `ssh host 'ps aux | grep -E "receive-pack|git push|index-pack" | grep -v grep'`],
  [null, 'Bash', 'grep -nE "git push|tail" notes.md | head'],
  [null, 'Bash', 'ls # 别写 git push origin x | tail'],
  [null, 'Bash', "cat > repro.mjs <<'EOF'\nconst c = 'git push origin HEAD | tail -1'\nEOF\nnode repro.mjs"],
  // #5 仍拦：PIPESTATUS 之后还有命令、取错下标、隔了命令、在子 shell 外、|| 之后
  ['push-pipe', 'Bash', 'git push origin HEAD:main 2>&1 | tail -3 && deploy'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -3; deploy; echo ${PIPESTATUS[0]}'],
  ['push-pipe', 'Bash', 'echo "${PIPESTATUS[0]}"; git push origin HEAD | tail -1'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -1; echo ${PIPESTATUS[0]}; git push backup HEAD'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -3 && echo ${PIPESTATUS[0]} && deploy'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -1\n[ "${PIPESTATUS[0]}" -eq 0 ] && deploy'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -1 && deploy # ${PIPESTATUS[0]}'],
  ['push-pipe', 'Bash', 'git push origin HEAD 2>&1 | grep -q rejected || deploy; echo ${PIPESTATUS[0]}'],
  ['push-pipe', 'Bash', 'git push origin HEAD | tail -1; echo ${PIPESTATUS[1]}'],
  ['push-pipe', 'Bash', '(git push origin HEAD | tail -1); echo ${PIPESTATUS[0]}'],
  // #5 仍拦：引号剥法不能放走真推送
  ['push-pipe', 'Bash', 'git commit -m "a | b; c" && git push origin HEAD | tail -1'],
  ['push-pipe', 'Bash', 'out="$(git push origin HEAD 2>&1 | tail -3)" && deploy'],
  ['push-pipe', 'Bash', "# don't forget\ngit push origin HEAD | tail -3 && deploy"],
  ['push-pipe', 'Bash', "echo $'it\\'s' ; git push origin HEAD | tail -3 && deploy"],
  ['push-pipe', 'Bash', "ssh host 'cd /srv/repo && git push origin main 2>&1 | tail -3 && ./deploy.sh'"],
  ['push-pipe', 'Bash', 'bash -c "cd /srv/repo && git push origin main | tail -1 && deploy"'],
  ['push-pipe', 'Bash', 'bash -c "git push origin main | tail -1 && deploy"'],
  ['push-pipe', 'Bash', 'git push origin HEAD \\\n  | tail -3 && deploy'],
  ['push-pipe', 'Bash', 'echo y | git push origin HEAD | tail -1; echo ${PIPESTATUS[0]}'],
  ['push-pipe', 'Bash', '{ git push origin HEAD | tail -1; }; deploy'],
  [null, 'Bash', '{ git push origin HEAD | tail -1; }; echo ${PIPESTATUS[0]}'],
  [null, 'Bash', 'echo y | git push origin HEAD && deploy'],
  ['push-pipe', 'Bash', "echo 'open ; git push origin HEAD | tail -1"],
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
  ['no-verify', 'Bash', `ssh host 'cd /srv/r && git push --no-verify origin main'`],
  [null, 'Bash', 'git commit -m "不再允许 --no-verify"'],
  [null, 'PowerShell', "git commit -m '不再允许 --no-verify'"],
  [null, 'Bash', 'git commit -m "说明 --no-verify 不许用"'.replace(' --no-verify', '')],
  // #8：--no-verify-xxx 是别的参数；后面紧跟 ) 或引号的仍是 --no-verify
  [null, 'Bash', 'git push --no-verify-placeholder origin main'],
  [null, 'Bash', 'git commit -m x --no-verify-ok'],
  ['no-verify', 'Bash', '(git push --no-verify)'],
  ['no-verify', 'Bash', "ssh host 'git push --no-verify'"],
  ['no-verify', 'Bash', 'git push --no-verify; ls'],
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
  [null, 'Bash', 'git commit -m "说明 gh run rerun 123 的代价"'],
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
  [null, 'Bash', 'grep -cE "foo|bar" app.log; echo "exit=$?"'],
  [null, 'Bash', `grep -E 'error|warn' build.log > out.txt; echo $?`],
  [null, 'Bash', 'node -e "console.log(1|2)"; echo $?'],
  ['exit-after-pipe', 'Bash', `grep -E 'a|b' x | wc -l; echo "exit=$?"`],
  ['exit-after-pipe', 'Bash', 'node check.mjs 2>&1 | grep -v WARN | tail -3; echo rc=$?'],
  // 管道最后一段就是要看退出码的命令：$? 是它的，放行
  [null, 'Bash', "printf 'refs/heads/main a\\n' | sh .githooks/pre-push > hook.log 2>&1; echo hook_exit=$?"],
  [null, 'Bash', 'cat input.json | node scripts/apply.mjs; echo "exit=$?"'],
  // ps-text-write / ps-text-write-bash
  ['ps-text-write', 'PowerShell', '(Get-Content a.md -Raw) -replace "x","y" | Set-Content a.md -Encoding utf8'],
  ['ps-text-write', 'PowerShell', '"hi" | Out-File notes.txt'],
  [null, 'PowerShell', 'Get-Content a.md -TotalCount 5'],
  ['ps-text-write-bash', 'Bash', 'powershell -c "Get-Content a.md | Set-Content b.md"'],
  [null, 'Bash', 'grep -n Set-Content docs/notes.md'],
  // psql-c-cjk（只在 Windows）
  ['psql-c-cjk', 'Bash', `psql -U app -d app -c "UPDATE t SET title='追踪矩阵' WHERE id=1"`, WIN],
  ['psql-c-cjk', 'Bash', `ssh root@host "echo ok" && psql -U app -c "UPDATE t SET title='追踪矩阵'"`, WIN],
  [null, 'Bash', `ssh -i key root@host "cd /opt/app && docker compose exec -T postgres psql -U app -c \\"select * from t where name='原型'\\""`, WIN],
  [null, 'Bash', `ssh root@host 'psql -U app -c "select 1 from t where n=中文"'`, WIN],
  [null, 'Bash', `psql -U app -d app -c "UPDATE t SET title='追踪矩阵' WHERE id=1"`, NONE],
  [null, 'Bash', 'psql -U app -d app -c "SELECT count(*) FROM t"', WIN],
  [null, 'Bash', 'psql -U app -d app -f fix.sql', WIN],
  // heredoc-backslash（只在 Windows；只拦不带引号的定界符）
  // 实测（2026-12-14，本机 Git Bash，od -c 看字节）：<<'EOF' 原样保留两个反斜杠；<<EOF 把 \\ 压成 \；\n 两种都不变
  ['heredoc-backslash', 'Bash', "cat > re.ts <<EOF\nexport const R = /a\\\\b/\nEOF", WIN],
  ['heredoc-backslash', 'Bash', "python - <<-PY\n\tprint('a\\\\b')\n\tPY", WIN],
  [null, 'Bash', "cat > re.ts <<'EOF'\nexport const R = /a\\\\b/\nEOF", WIN],
  [null, 'Bash', "python - <<'EOF'\nprint('a\\nb')\nEOF", WIN],
  [null, 'Bash', "cat > a.txt <<EOF\nplain\nEOF\nnode -e 'x' # \\\\ 在结束标记之后", WIN],
  [null, 'Bash', 'echo a <<< "b\\\\c"', WIN],
  [null, 'Bash', "git commit -q -F - <<'EOF'\n说明第一行\n\n说明第二行\nEOF", WIN],
  [null, 'Bash', "cat > re.ts <<'EOF'\nexport const R = /a\\\\b/\nEOF", NONE],
  // git-ssh-command-empty
  ['git-ssh-command-empty', 'Bash', 'GIT_SSH_COMMAND= git pull -q --rebase origin main && git push -q origin HEAD:main'],
  ['git-ssh-command-empty', 'Bash', "cd x; GIT_SSH_COMMAND='' git push origin HEAD"],
  ['git-ssh-command-empty', 'Bash', 'export GIT_SSH_COMMAND='],
  [null, 'Bash', 'GIT_SSH_COMMAND="ssh -i ~/.ssh/k" git pull origin main'],
  [null, 'Bash', "GIT_SSH_COMMAND='ssh -o StrictHostKeyChecking=no' git push origin HEAD"],
  [null, 'Bash', 'echo $GIT_SSH_COMMAND'],
  // P17：heredoc 正文里的字样不算命令（写进文档、提交说明）
  [null, 'Bash', "cat >> traps.md <<'EOF'\n- 有人把 psql -c 中文 当命令；git push origin x | tail -1; echo $?\nEOF", WIN],
  [null, 'Bash', "cat > notes.md <<'EOF'\ngit add -A 与 git push --no-verify 都不要用\nEOF"],
  ['add-all', 'Bash', "git add -A <<'EOF'\nx\nEOF"],
  ['push-pipe', 'Bash', "cat > n.md <<'EOF'\nhello\nEOF\ngit push origin HEAD | tail -1"],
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
  [null, 'Bash', 'docker exec pg psql -U app -c "select 1 where a < b"'],
  // git-archive-crlf（只在 Windows）
  ['git-archive-crlf', 'Bash', 'git archive --format=tar.gz -o out.tar.gz HEAD', WIN],
  [null, 'Bash', 'git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz -o out.tar.gz HEAD', WIN],
  [null, 'Bash', 'git archive --format=tar.gz -o out.tar.gz HEAD', NONE],
  // rebase-then-push
  ['rebase-then-push', 'Bash', 'git pull --rebase --autostash origin main; git push origin HEAD:main'],
  ['rebase-then-push', 'Bash', 'git rebase origin/main; git push -f origin fix-1'],
  [null, 'Bash', 'git pull -q --rebase origin main && git push -q origin HEAD:main'],
  [null, 'Bash', 'if git pull -q --rebase origin main; then git push origin HEAD:main; else echo REBASE_FAILED; fi'],
  [null, 'Bash', 'git commit -m "说明 git rebase x; git push y 的坑"'],
  // if-cond-pipe
  ['if-cond-pipe', 'Bash', 'if git pull --rebase origin main 2>&1 | tail -1; then git push origin HEAD:main; fi'],
  ['if-cond-pipe', 'Bash', 'while git fetch origin | grep -q x; do sleep 5; done'],
  [null, 'Bash', 'if git pull -q --rebase origin main; then git push origin HEAD:main; fi'],
  [null, 'Bash', 'if git diff --quiet || false; then echo clean; fi'],
  [null, 'Bash', 'if echo "$out" | grep -q ok; then echo yes; fi'],
  [null, 'Bash', 'if git grep -qE "foo|bar" -- src; then echo hit; fi'],
  [null, 'Bash', `while git log --grep='a|b' -1 >/dev/null; do sleep 1; done`],
  // push-then-continue
  ['push-then-continue', 'Bash', 'git push -q origin HEAD:main; git push aliyun HEAD:main'],
  ['push-then-continue', 'Bash', 'git push origin HEAD:main; python scripts/claim.py done task-1'],
  ['push-then-continue', 'Bash', 'git push origin HEAD:main; git worktree remove ../repo-r1; git branch -d r1'],
  [null, 'Bash', 'git push -q origin HEAD:main; echo "push exit $?"; git log -1 --oneline'],
  [null, 'Bash', 'git push origin HEAD:main && python scripts/claim.py done task-1'],
  [null, 'Bash', 'if git push origin HEAD:main; then python scripts/claim.py done task-1; fi'],
  [null, 'Bash', 'git commit -m "docs: 不要写 git push origin main; git push backup main"'],
  // reset-hard-undo
  ['reset-hard-undo', 'Bash', 'git reset --hard HEAD~1'],
  ['reset-hard-undo', 'PowerShell', 'git reset HEAD^ --hard'],
  [null, 'Bash', 'git reset --soft HEAD~1'],
  [null, 'Bash', 'git reset --hard origin/main'],
  [null, 'Bash', 'git commit -m "不要 git reset --hard HEAD~1"'],
  // closing-keyword-negated
  ['closing-keyword-negated', 'Bash', 'git commit -m "临时绕过（Fixes #676 待改回后关闭，本提交不关）"'],
  ['closing-keyword-negated', 'Bash', 'git commit -m "workaround, closes #12 later, do not close yet"'],
  [null, 'Bash', 'git commit -m "修复导出（Fixes #676）"'],
  [null, 'Bash', 'git commit -m "临时绕过，不关单（见 #676）"'],
  ['closing-keyword-negated', 'Bash', "git commit -F - <<'EOF'\n临时绕过\nFixes #12 待改回后关闭，本提交不关\nEOF"],
  [null, 'Bash', "git commit -F - <<'EOF'\n修复导出\nFixes #12\nEOF"],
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
  // py-stdin-cjk（只在实测 python 标准输入不按 UTF-8 解码的机器上）
  ['py-stdin-cjk', 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\ns = open('a.md', encoding='utf-8').read()\nprint('锚点' in s)\nEOF", GBK],
  ['py-stdin-cjk', 'Bash', "cd x && python - <<-PY\n\ts = '锚点'\n\tPY", GBK],
  [null, 'Bash', "PYTHONUTF8=1 backend/venv/Scripts/python.exe - <<'EOF'\nprint('锚点')\nEOF", GBK],
  [null, 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\nprint('anchor')\nEOF", GBK],
  // #9：中文在 python heredoc 之后（别的 heredoc、commit 说明）不算
  [null, 'Bash', "python - <<'PY'\nprint(1)\nPY\ncat >> notes.md <<'EOF'\n中文\nEOF", GBK],
  [null, 'Bash', "python - <<'PY'\nprint(1)\nPY\ngit commit -m \"修复\"", GBK],
  // 前提不成立（实测按 UTF-8 解码，或不在 Windows）不拦
  [null, 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\nprint('锚点')\nEOF", WIN],
  [null, 'Bash', "backend/venv/Scripts/python.exe - <<'EOF'\nprint('锚点')\nEOF", NONE],
  // mklink-relative（#4）
  ['mklink-relative', 'Bash', String.raw`cmd //c "mklink /J wt\web\node_modules ..\..\src\node_modules"`],
  ['mklink-relative', 'Bash', String.raw`cd x && cmd.exe //c 'mklink /j C:\wt\nm src\nm'`],
  ['mklink-relative', 'Bash', String.raw`cmd //c "mklink /J \"C:\my wt\nm\" \"..\src nm\""`],
  ['mklink-relative', 'Bash', String.raw`cmd //c mklink //J 'C:\wt\nm' '..\nm'`],
  ['mklink-relative', 'PowerShell', String.raw`cmd /c mklink /J "C:\wt\nm" "..\src\nm"`],
  [null, 'Bash', String.raw`cmd //c "mklink /J C:\wt\nm D:\src\nm"`],
  [null, 'Bash', String.raw`cmd //c "mklink /J wt\nm D:\src\nm"`],
  [null, 'Bash', String.raw`cmd //c "mklink /J \"C:\my wt\nm\" \"D:\src nm\""`],
  [null, 'PowerShell', 'cmd /c mklink /J "$wt\\nm" "$src\\nm"'],
  [null, 'Bash', String.raw`cmd //c "mklink /D C:\wt\nm ..\src\nm"`],
  [null, 'Bash', String.raw`git commit -m "说明 mklink /J a ..\b 的坑"`],
  // read-credential-file
  ['read-credential-file', 'Bash', 'cat C:/Users/me/Desktop/demo-password.txt'],
  ['read-credential-file', 'Bash', 'head -3 ~/Desktop/prod-aksk.txt'],
  ['read-credential-file', 'Bash', 'cat ~/.ssh/id_ed25519'],
  ['read-credential-file', 'Bash', 'cd x && cat deploy/server.pem | head'],
  ['read-credential-file', 'PowerShell', 'Get-Content "$env:USERPROFILE\\Desktop\\db-secret.json"'],
  [null, 'Bash', 'ssh -i C:/Users/me/Desktop/server.pem root@host uptime'],
  [null, 'Bash', 'cat src/modules/iam/password.service.ts'],
  [null, 'Bash', 'cat ~/.ssh/id_ed25519.pub'],
  [null, 'Bash', 'grep -n secret config/app.ts'],
  [null, 'Bash', 'cat docs/password-policy.md'],
]

const RELAY = new Set<Condition>(['relay'])
const UNATT = new Set<Condition>(['unattended'])

// 看 run_in_background / timeout 的规则（#4）：[规则 id 或 null, 命令, 前提, timeout]，都按后台执行判
const BG_CASES: Array<[string | null, string, Set<Condition>?, number?]> = [
  // bg-full-test：只在接力链项目里
  ['bg-full-test', 'npx vitest run --maxWorkers=1', RELAY],
  ['bg-full-test', 'cd apps/web && pnpm exec vitest run > /tmp/t.log 2>&1', RELAY],
  ['bg-full-test', 'pnpm test', RELAY],
  ['bg-full-test', 'CI=1 pnpm --filter web test 2>&1 | tail -5', RELAY],
  ['bg-full-test', 'npm run test -- --silent; echo done', RELAY],
  ['bg-full-test', 'backend/venv/Scripts/python.exe -m pytest -q', RELAY],
  ['bg-full-test', '.venv/bin/pytest', RELAY, 3600000],
  ['bg-full-test', 'bash -c "pytest -x"', RELAY],
  [null, 'npx vitest run --maxWorkers=1'],
  [null, 'npx vitest run src/a.test.ts', RELAY],
  [null, 'npx vitest run --shard=1/4', RELAY],
  [null, 'pytest tests/test_a.py -q', RELAY],
  [null, 'pytest -k login', RELAY],
  [null, 'pip install pytest', RELAY],
  [null, 'pnpm add -D jest', RELAY],
  [null, 'pnpm test:unit', RELAY],
  [null, 'git commit -m "后台别跑 pnpm test"', RELAY],
  // bg-server-no-timeout
  ['bg-server-no-timeout', 'pnpm dev', UNATT],
  ['bg-server-no-timeout', 'cd apps/web && PORT=3001 npm run dev -- --port 3001 > dev.log 2>&1', UNATT],
  ['bg-server-no-timeout', 'pnpm --filter web dev:e2e', UNATT],
  ['bg-server-no-timeout', 'pnpm --filter=web -r dev', UNATT],
  ['bg-server-no-timeout', 'npm start', UNATT],
  ['bg-server-no-timeout', 'npx vite --host', UNATT],
  ['bg-server-no-timeout', 'npx vite preview', UNATT],
  ['bg-server-no-timeout', 'npx next dev', UNATT],
  ['bg-server-no-timeout', 'node scripts/e2e-stack.mjs --keep', UNATT],
  ['bg-server-no-timeout', 'node dist/server.js', UNATT],
  ['bg-server-no-timeout', 'backend/venv/Scripts/python.exe -m uvicorn app:app --port 8000', UNATT],
  ['bg-server-no-timeout', 'python -m http.server 8080', UNATT],
  [null, 'pnpm dev', UNATT, 7200000],
  [null, 'pnpm dev'], // 交互会话的后台任务没有时限,
  [null, 'npx vite build', UNATT],
  [null, 'npx vitest run src/a.test.ts'],
  [null, 'pnpm build', UNATT],
  [null, 'node scripts/server-check.test.mjs', UNATT],
  [null, 'node --test hooks/server.test.js', UNATT],
  [null, 'npm install vite', UNATT],
  [null, 'tail -f dev-server.log', UNATT],
  [null, 'git commit -m "pnpm dev 要设 timeout"', UNATT],
]

test('后台规则：看 run_in_background、timeout 和是否接力链；前台一律不拦', () => {
  const wrong: string[] = []
  for (const [want, command, conds, timeout] of BG_CASES) {
    const got = check('Bash', command, conds ?? NONE, { background: true, timeout })?.id ?? null
    if (got !== want) wrong.push(`应 ${want} 实 ${got}：${command}`)
    const fg = check('Bash', command, conds ?? NONE, { background: false, timeout })?.id ?? null
    if (fg !== null) wrong.push(`前台不该拦 ${fg}：${command}`)
  }
  expect(wrong).toEqual([])
})

test('规则表：该拦的拦、不该拦的放', () => {
  for (const [want, tool, command, conds] of CASES) {
    expect([command, check(tool, command, conds ?? NONE)?.id ?? null]).toEqual([command, want])
  }
})

test('stripHeredocs：剥正文与结束标记，保留命令行；未结束的剥到末尾', () => {
  expect(stripHeredocs("cat <<'EOF'\na\nEOF\nls")).toBe("cat <<'EOF'\nls")
  expect(stripHeredocs('cat <<-X\n\tbody\n\tX\nls')).toBe('cat <<-X\nls')
  expect(stripHeredocs("cat <<'EOF'\nEOF-not-end\nEOF\nls")).toBe("cat <<'EOF'\nls")
  expect(stripHeredocs("a <<A; b <<B\n1\nA\n2\nB\nls")).toBe('a <<A; b <<B\nls')
  expect(stripHeredocs("cat <<'EOF'\nno end")).toBe("cat <<'EOF'")
  expect(stripHeredocs('cat <<< "x"\nls')).toBe('cat <<< "x"\nls')
})

test('stripQuotes：清空引号里的数据和注释；会执行的部分照留；未闭合原样保留', () => {
  expect(stripQuotes(`a 'x | y' b`)).toBe(`a '' b`)
  expect(stripQuotes(`echo "exit=\${PIPESTATUS[0]} $x|y $?"`)).toBe(`echo "\${PIPESTATUS[0]}$x$?"`)
  expect(stripQuotes(`echo "a \\" | b" | c`)).toBe(`echo "" | c`)
  expect(stripQuotes(`echo \\" | b`)).toBe(`echo \\" | b`)
  expect(stripQuotes(`echo "it's" 'a"b' | c`)).toBe(`echo "" '' | c`)
  expect(stripQuotes(`echo $'it\\'s' | c`)).toBe(`echo $'' | c`)
  expect(stripQuotes(`echo 'open | x`)).toBe(`echo 'open | x`)
  expect(stripQuotes(`ls # don't | x\necho 'a|b'`)).toBe(`ls #\necho ''`)
  expect(stripQuotes(`echo \${#a} 'x'`)).toBe(`echo \${#a} ''`)
  expect(stripQuotes(`x="$(a | b)" y="c|d"`)).toBe(`x="$(a | b)" y=""`)
  expect(stripQuotes(`ssh h 'a | grep "x|y"' | z 'q'`)).toBe(`ssh h ' a | grep "" ' | z ''`)
  expect(stripQuotes(`docker exec c sh -c "a | b 'p|q'"`)).toBe(`docker exec c sh -c " a | b '' "`)
  expect(stripQuotes('a \\\n| b \\x')).toBe('a  | b \\x')
})

// 测试环境没有 fs / env：用内存里的替身，验证 logDenial 对 $.fs / $.env 的用法
// 文件版本 = 内容长度（日志只会变长）；带 ifVersion 的写只在版本没变时生效。beforeWrite 模拟别的会话抢在写之前插进来
function fakeIo(files: Map<string, string>, env: Record<string, string>, failWrite = false, beforeWrite = () => {}) {
  const version = (p: string) => files.get(p)?.length ?? 0
  return {
    fs: {
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { version: version(p) } },
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, d: string, o?: { ifVersion: number }) => {
        if (failWrite) throw new Error('EACCES')
        beforeWrite()
        if (o && o.ifVersion !== version(p)) return { isSet: false, version: version(p) }
        files.set(p, d)
        return { isSet: true, version: version(p) }
      },
    },
    env: { get: async (n: string) => env[n] },
  } as unknown as Parameters<typeof logDenial>[0]
}

test('hitContext：命中处前后各 80 字，取规则实际匹配的文本；命中段过长时留头尾', () => {
  const ctx = (tool: string, command: string, conds = NONE) => hitContext(check(tool, command, conds)!, command)
  // 命中在 200 字之后（#7）
  const far = ctx('Bash', `echo ${'a'.repeat(300)}; git checkout -- docs/x/; echo ${'b'.repeat(300)}`)
  expect(far).toContain('git checkout -- docs/x/')
  expect(far.startsWith('a'.repeat(70))).toBe(true)
  expect(far.endsWith('b'.repeat(70))).toBe(true)
  expect(far.length).toBeLessThan(200)
  // heredoc 正文、引号里的数据不在匹配文本里
  expect(ctx('Bash', "cat <<'EOF'\nbody\nEOF\ngit add -A")).toBe("cat <<'EOF'\ngit add -A")
  expect(ctx('Bash', 'git commit -m "secret" --no-verify')).toBe('git commit -m "" --no-verify')
  // 命中段很长：头尾都在
  const long = ctx('Bash', `git push ${'c'.repeat(3000)} | tail`)
  expect(long.startsWith('git push c')).toBe(true)
  expect(long.endsWith('| tail')).toBe(true)
  expect(long.length).toBeLessThan(500)
})

test('拒绝日志：一行 = 时间、规则 id、命令前 200 字、命中片段；追加不覆盖；写失败不抛', async () => {
  const line = formatDenial('add-all', 'git add -A\n' + 'x'.repeat(300), 'git add\t-A\nls', new Date('2026-12-14T00:00:00Z'))
  const [t, id, cmd, hit, ...rest] = line.trimEnd().split('\t')
  expect(t).toBe('2026-12-14T00:00:00.000Z')
  expect(id).toBe('add-all')
  expect(cmd!.length).toBe(200)
  expect(cmd!.startsWith('git add -A x')).toBe(true)
  expect(hit).toBe('git add -A ls') // 制表符、换行换成空格，不破坏分栏
  expect(rest).toEqual([])

  const files = new Map<string, string>()
  const io = fakeIo(files, { USERPROFILE: 'C:\\Users\\u\\' })
  await logDenial(io, 'add-all', 'git add -A', 'git add -A')
  await logDenial(io, 'rerun-full', 'gh run rerun 1', 'gh run rerun 1')
  expect([...files.keys()]).toEqual(['C:\\Users\\u/.dev-guard/denials.log'])
  const lines = [...files.values()][0]!.trimEnd().split('\n')
  expect(lines.map(l => l.split('\t')[1])).toEqual(['add-all', 'rerun-full'])

  await logDenial(fakeIo(new Map(), { HOME: '/h' }, true), 'x', 'y', 'y') // 写失败：不抛
  await logDenial(fakeIo(new Map(), {}), 'x', 'y', 'y') // 没有用户目录：不写、不抛
})

test('拒绝日志：写之前别的会话插进来的行不丢（#11）；一直抢不到就放弃，不覆盖别人的', async () => {
  const P = '/h/.dev-guard/denials.log'
  const ids = (files: Map<string, string>) => (files.get(P) ?? '').trimEnd().split('\n').map(l => l.split('\t')[1])
  for (const start of ['', 't\told\tc\th\n']) { // 文件还不存在、已存在
    const files = new Map<string, string>(start ? [[P, start]] : [])
    let left = 2
    const io = fakeIo(files, { HOME: '/h' }, false, () => { if (left-- > 0) files.set(P, (files.get(P) ?? '') + `t\tother${left}\tc\th\n`) })
    await logDenial(io, 'mine', 'cmd', 'cmd')
    expect(ids(files)).toEqual([...(start ? ['old'] : []), 'other1', 'other0', 'mine'])
  }
  const busy = new Map<string, string>()
  await logDenial(fakeIo(busy, { HOME: '/h' }, false, () => { busy.set(P, (busy.get(P) ?? '') + 't\tother\tc\th\n') }), 'mine', 'cmd', 'cmd')
  expect(new Set(ids(busy))).toEqual(new Set(['other']))
})

test('每条规则都至少有一个该拦的例子（新规则不能没测试就进表）', () => {
  const covered = new Set([...CASES, ...BG_CASES].map(c => c[0]).filter(Boolean))
  expect(RULES.filter(r => !covered.has(r.id)).map(r => r.id)).toEqual([])
})

test('经引擎调用：命中规则的命令被拒，拒绝信息带规则 id；其余照常执行', async ($, on) => {
  let relay = false
  on('session.cwd', () => ({ value: 'D:\\r' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: relay && (e as { path: string }).path.replaceAll('\\', '/').toLowerCase() === 'd:/r/.relay' }) as never)
  const ran: string[] = []
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    ran.push(e.command)
    return { result: { stdout: 'ok', stderr: '', interrupted: false } } as never
  })
  const denied = await $.tool.call({ tool: 'Bash', command: 'git add -A' })
  expect(String(denied.deny)).toContain('[add-all]')
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  // 后台规则：run_in_background、timeout 从工具输入取，接力链按当前目录下有没有 .relay 判
  await $.session.start({ cwd: 'D:\\r', surface: null, isInteractive: false })
  expect(String((await $.tool.call({ tool: 'Bash', command: 'pnpm dev', run_in_background: true })).deny)).toContain('[bg-server-no-timeout]')
  await $.tool.call({ tool: 'Bash', command: 'pnpm dev', run_in_background: true, timeout: 7200000 })
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', run_in_background: true })
  relay = true
  expect(String((await $.tool.call({ tool: 'Bash', command: 'pnpm test', run_in_background: true })).deny)).toContain('[bg-full-test]')
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' })
  expect(ran).toEqual(['git status', 'pnpm dev', 'pnpm test', 'pnpm test'])
})
