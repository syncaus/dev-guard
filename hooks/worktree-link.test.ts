import { expect, test } from 'claude-code/testing'
import { findWorktreeJunction, type Io } from './worktree-link'

// 内存里的 .git：D:/r 是主仓库（.git 是目录），D:/wt 是它的 worktree，D:/r/.wt/a 是建在主仓库里面的 worktree，
// D:/wt/clone 是 worktree 里又克隆的仓库，D:/r/sub 是主仓库的子模块，D:/wt/sub 是 worktree 里的子模块（.git 都是文件，但不是 worktree）
const GIT: Record<string, string | null> = {
  'd:/r/.git': null,
  'd:/wt/.git': 'gitdir: D:/r/.git/worktrees/wt\n',
  'd:/r/.wt/a/.git': 'gitdir: D:/r/.git/worktrees/a\n',
  'd:/wt/clone/.git': null,
  'd:/r/sub/.git': 'gitdir: ../.git/modules/sub\n',
  'd:/wt/sub/.git': 'gitdir: D:/r/.git/worktrees/wt/modules/sub\n',
}
// 引擎把路径换成反斜杠再交给 fs
const key = (p: string) => p.replaceAll('\\', '/').toLowerCase()
const io = {
  fs: {
    read: async (p: string) => {
      const v = GIT[key(p)]
      if (v == null) throw new Error(v === null ? 'EISDIR' : 'ENOENT')
      return v
    },
  },
} as unknown as Io

// [该不该拦, 当前目录, 命令]
const CASES: Array<[boolean, string, string]> = [
  // mklink /J，绝对路径；大小写、正反斜杠、引号写法
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`cmd /c mklink /J "d:\WT\web\nm" "D:\r\web\nm"`],
  [true, 'D:\\r', String.raw`cmd //c "mklink /J \"D:\wt\nm\" \"D:\my src\nm\""`],
  [true, 'D:\\r', String.raw`MSYS_NO_PATHCONV=1 cmd /c "mklink /J D:\\wt\\nm D:\\r\\nm"`],
  // 链接是相对路径：按当前目录，或命令里前面的 cd
  [true, 'D:\\wt', String.raw`cmd //c "mklink /J web\nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`cd /d/wt && cmd //c "mklink /J nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`cmd //c "cd /d D:\wt && mklink /J nm D:\r\nm"`],
  [false, 'D:\\wt', String.raw`cd "$X" && cmd //c "mklink /J nm D:\r\nm"`],
  // New-Item
  [true, 'D:\\r', String.raw`New-Item -ItemType Junction -Path D:\wt\nm -Target D:\r\nm | Out-Null`],
  [true, 'D:\\r', String.raw`New-Item -Path 'D:\wt\nm' -Value "D:\r\nm" -ItemType Junction -Force`],
  [true, 'D:\\r', String.raw`New-Item D:\wt\nm -Type Junction -Target D:\r\nm`],
  [true, 'D:\\r', String.raw`New-Item -ItemType Junction -Path D:\wt -Name nm -Target D:\r\nm`],
  [true, 'D:\\r', String.raw`powershell -c "New-Item -ItemType Junction -Path D:\wt\nm -Target D:\r\nm"`],
  // 同一条命令里给变量赋了字面值
  [true, 'D:\\r', String.raw`$w = 'D:\wt'; $s="D:\r"; New-Item -ItemType Junction -Path "$w\nm" -Target "$s\nm"`],
  [false, 'D:\\r', String.raw`New-Item -ItemType Junction -Path "$w\nm" -Target D:\r\nm`],
  // worktree 建在主仓库里面；子模块在 worktree 里
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\r\.wt\a\nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\sub\nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\clone\nm D:\r\nm"`],
  // 同一条命令里先建 worktree 再建链接（.git 还不存在）
  [true, 'D:\\r', String.raw`git worktree add -q ../new -b new && cmd //c "mklink /J D:\new\nm D:\r\nm"`],
  [true, 'D:\\r', String.raw`git worktree add -b new ../new origin/main; cmd //c "mklink /J ..\new\nm D:\r\nm"`],
  // 有好几条，只有后面的有问题
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\r\a D:\x"; cmd //c "mklink /J D:\wt\nm D:\r\nm"`],
  // 放行：不在 worktree 里；目标在同一个 worktree 里；子模块；不是 junction
  [false, 'D:\\r', String.raw`cmd //c "mklink /J D:\r\nm D:\x\nm"`],
  [false, 'D:\\r', String.raw`cmd //c "mklink /J D:\other\nm D:\r\nm"`],
  [false, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\nm D:\wt\pkg\nm"`],
  [false, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\sub\nm D:\wt\nm"`],
  [false, 'D:\\r', String.raw`cmd //c "mklink /J D:\r\sub\nm D:\x\nm"`],
  [true, 'D:\\r', String.raw`cmd //c "mklink /J D:\wt\nm D:\wt2\nm"`],
  [false, 'D:\\r', String.raw`cmd //c "mklink /D D:\wt\nm D:\r\nm"`],
  [false, 'D:\\r', String.raw`New-Item -ItemType SymbolicLink -Path D:\wt\nm -Target D:\r\nm`],
  [false, 'D:\\r', String.raw`New-Item -ItemType Directory -Path D:\wt\nm`],
  [false, 'D:\\r', "cat > a.md <<'EOF'\ncmd /c mklink /J D:\\wt\\nm D:\\r\\nm\nEOF"],
]

test('worktree 里指向外部的 junction：该拦的拦、不该拦的放', async () => {
  const wrong: string[] = []
  for (const [want, cwd, command] of CASES) {
    if (((await findWorktreeJunction(io, command, cwd)) !== undefined) !== want) wrong.push(`应${want ? '拦' : '放'}：${command}`)
  }
  expect(wrong).toEqual([])
})

test('返回命中的那一段，给拒绝日志用', async () => {
  expect(await findWorktreeJunction(io, String.raw`echo hi; cmd //c "mklink /J D:\wt\nm D:\r\nm"; ls`, 'D:\\r')).toBe(String.raw`mklink /J D:\wt\nm D:\r\nm`)
})

test('经引擎调用：两个工具都拒绝并带规则 id；不相关的命令照常执行', async ($, on) => {
  on('session.cwd', () => ({ value: 'D:\\r' }))
  on('fs.read', async (_, e) => ({ value: await io.fs.read((e as { path: string }).path) }) as never)
  const ran: string[] = []
  on('tool.call', { tool: 'Bash' }, (_, e) => { ran.push(e.command); return { result: { stdout: '', stderr: '', interrupted: false } } as never })
  const a = await $.tool.call({ tool: 'Bash', command: String.raw`cmd //c "mklink /J D:\wt\nm D:\r\nm"` })
  expect(String(a.deny)).toContain('[worktree-junction]')
  const b = await $.tool.call({ tool: 'PowerShell', command: String.raw`New-Item -ItemType Junction -Path D:\wt\nm -Target D:\r\nm` })
  expect(String(b.deny)).toContain('[worktree-junction]')
  await $.tool.call({ tool: 'Bash', command: String.raw`cmd //c "mklink /J D:\r\nm D:\x\nm"` })
  expect(ran.length).toBe(1)
})
