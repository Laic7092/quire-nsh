优先查看 README、`.nsh/types` 与源码类型声明，用最小测试验证行为；除非明确要求，尽量不要主动翻框架源码。

这是 nsh TSX 项目（Quire 阅读器，Rust crate 位于 `ext/`）：项目说明见 `README.md`，API 类型见 `.nsh/types`，框架文档见 `https://nsh.dev/llms.txt`。

## 代码约定

- 源码（TS/TSX、Rust、shell、CI 与配置、SVG）不写注释：不要添加行注释、块注释、JSDoc、`///` 文档注释或 JSX 注释，`README.md` 只保留面向用户的说明。`nsh check` 对 Rust 导出项缺少文档注释的警告是预期结果，不要为此补回注释。
- nsh 组件函数只运行一次，不会因 prop 变化而重新渲染：不要在函数体里把响应式 prop 读成常量（例如 `const cloud = hasCloudCopy(props.book)`），否则 UI 不会更新。响应式值必须在 JSX 绑定里直接读取（通过 Accessor 调用 prop），或放进 `computed` / `effect` 中跟踪。
- 主题：不要在函数体里保存 `token(...)` 或主题相关 props；颜色优先使用 token class（`bg-background`、`text-foreground`、`border-border` 等），必须传原生颜色值（`tintColor`、SVG fill/style 等）时在 JSX 中直接调用 `token(...)`。除 Reader palette、封面/媒体等固有渲染颜色外不要硬编码颜色。
- 安全区：`Page`、`Sheet`、`Dialog` 根容器只处理左右安全区，不得在根节点垫底部安全区，页面背景和滚动容器必须铺满到屏幕下沿；底部安全区由滚动/列表的内容底部内边距（`env(safe-area-inset-bottom)` 或 JSX 中直接读取 `safeArea().bottom`）以及底部悬浮控件自行避开。不要新增 `screenEdge`、`tabBarClearance`、`SafeFrame` 这类中间层或 helper。
- 页面标题栏：Library、Stats 等自建的 `LargeTitleHeader` 是既定设计，不要改用 `NavPage` 原生 header 替换。
- 封装：优先删除多余封装和死代码，复用现有组件与官方基础组件；不新增只包一层的组件或只有单一使用的抽象。

## 验证

- `nsh check`：类型检查，同时检查 `ext/` 下的 Rust crate。
- `nsh test`：运行 `tests/` 下的界面/端到端测试与 `src/` 下的单元测试（`*.test.ts` / `*.test.tsx`），以及 Rust crate 测试；`nsh test tests` 只跑界面测试。
- 改动阅读器热路径时注意 `ReaderPerformance.test.tsx` 里的 `app.workCounts()` 断言。
- `nsh test` 会先编译 Rust crate；GitHub 慢时把本地 `rule-rt` 仓库的对应提交 fetch 进 `$CARGO_HOME/git/db/rule-rt-*`（或用 cargo patch 指向本地路径），再跑 `CARGO_NET_OFFLINE=true nsh test tests`。
- 改动主题或安全区时，至少覆盖：打开弹框后 `app.setColorScheme` 不重进即更新，以及横屏 `safeArea` 下页面与弹框内容不越界。

## 独立 worktree

如果要在独立 worktree 里开发：用 `scripts/worktree.sh <branch> [name]` 创建。`git worktree` 不会带上被忽略的 `.nsh/` 和 `target/`，直接 `nsh test` 会从零编译 Rust 运行时代价很高；脚本会复制并改写 `.nsh/`、硬链接克隆 `target/` 来复用编译缓存（用完记得 `git worktree remove <路径>` 并删除分支）。
