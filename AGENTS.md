优先查看文档和类型声明，用最小测试验证行为；除非明确要求，尽量不要主动翻框架源码。

这是 nsh TSX 项目：项目说明见 `README.md`，API 类型见 `.nsh/types`，框架文档见 `https://nsh.dev/llms.txt`。

nsh 组件函数只运行一次，不会因 prop 变化而重新渲染：不要在函数体里把响应式 prop 读成常量（例如 `const cloud = hasCloudCopy(props.book)`），否则 UI 不会更新。响应式值必须在 JSX 绑定里直接读取（通过 Accessor 调用 prop），或放进 `computed` / `effect` 中跟踪。

如果要在独立 worktree 里开发：用 `scripts/worktree.sh <branch> [name]` 创建。`git worktree` 不会带上被忽略的 `.nsh/` 和 `target/`，直接 `nsh test` 会从零编译 Rust 运行时代价很高；脚本会复制并改写 `.nsh/`、硬链接克隆 `target/` 来复用编译缓存（用完记得 `git worktree remove <路径>` 并删除分支）。
