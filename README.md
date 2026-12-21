# Quire · 阅读器

Quire 是一个用 [nsh](https://nsh.dev)（当前 0.10.1）编写的原生 **EPUB / TXT** 阅读器：TSX 负责界面外壳与周边页面，`ext/` 下的四个 Rust crate 提供阅读视图、排版引擎、流式 EPUB 导入和 Legado 书源引擎。

阅读正文（分页、滚动、裁剪、文字、图片、链接、高亮与选区渲染）是纯 Rust 原生视图 `PagedView` / `ScrollView`，不经过 WebView 或 HTML 运行时；WebView 只用于书源登录/验证/网页抓取和“在网页中打开”。书的解析、CSS 层叠、流式排版和分页由项目自己的 `quire-layout` 完成，文本断行与行盒测量交给平台原生 `Text` 引擎（CoreText / StaticLayout / Pango / Web），让测量与绘制共用同一套断行规则。

## 功能

### 书架与导入

- 原生大标题书架；网格 / 列表切换，按最近阅读、书名、作者或手动排序（手动保留书架顺序），选择会记住；列表模式行间有分隔线。没有封面或封面加载失败时按书名生成书脊颜色和居中书名。
- 导入入口：系统文件选择器多选（EPUB / TXT，单文件上限 512 MiB）、拖放到书架（桌面与 iPad）、系统“用 Quire 打开”（`Application.on("openFiles")`）。
- 重复检测：内容/源文件 SHA-256、书源 URL、归一化后的书名+作者；重复时提示已在书架里。
- 长按封面或桌面右键打开菜单（iOS/Android 为系统菜单）：编辑图书信息、备份到云端 / 释放本机内容、删除。删除使用系统确认框，同时清除正文、进度、封面缓存和标注并记录同步墓碑。书架选择模式与同步入口收在右上角“显示与排序”聚合菜单里；选择模式下网格勾选框位于封面右下角、列表位于行最左侧居中，状态与勾选样式实时更新，支持全选、完成及批量删除，确认后同样清理并记录墓碑。
- 编辑图书信息：改书名、作者，选择（压缩到 1200px / 0.85）、移除或恢复封面；只改书架元数据与封面，不动正文。
- 每本书显示阅读进度与云状态（仅本机 / 本机·云 / 云端 / 无正文）；空书架给出导入提示。

### 阅读

- 两种模式随时切换并保留章与章内位置：**无缝滚动**（章节连续、预取前后章、前插时补偿滚动偏移、长章节只挂载视口附近图元）和**分页**（一屏一页、左右滑动或点击屏幕两侧翻页、跨章连续、快速连点每次只翻一页、当前章与前后章预排）。分页翻页动画可选**滑动**或**淡入淡出**，切换动画不重新分页；分页按行贪心填满当前页，默认不强制孤行寡行（`orphans`/`widows` 为 1），书中 CSS 显式设置时按作者规则分页。
- 阅读设置：字号 13–28、行距 1.5 / 1.75 / 2.0 / 2.3、页边距 8–48、段间距 0–2 行、字体（原书 / 衬线 / 无衬线）、配色（自动 / 纸白 / 米黄 / 夜间）；默认自动跟随设备或应用的深浅色并实时切换。
- 悬浮 chrome：返回、导航历史后退/前进、全文搜索、书签与笔记、目录、阅读设置；点正文（分页点中间区域）显示/隐藏，分页点左右 1/4 翻页，滚动模式点任意处切换。显示/隐藏不改变正文版心，不触发重排。
- 阅读内导航历史：目录、书签、高亮/笔记、搜索结果、脚注与正文链接等跳转自动记录当前位置，可逐步后退或前进；普通翻页与滚动只更新当前位置，不新增历史节点。
- 分页每页铺满屏幕（含安全区），页头书名、页尾章节 / 页码 / 百分比属于该页并随页面一起滑动；滚动模式底部显示章节名与全书百分比胶囊。
- 目录：章节目录与锚点定位；当前章高亮；点击跳转并有触感反馈。
- 书签、高亮与笔记：书签记录当前章与章内位置（同章内比例差小于 1% 视为同一位置，不重复添加）；选中文字后系统选区菜单附带“高亮”“笔记”，笔记可输入文字；在“书签与笔记”面板中查看、跳转、删除。高亮与笔记保存选区起止 `blockId + blockOffset` / `endBlockId + endBlockOffset` 锚点（UTF-16 偏移），支持跨块、跨段落选区：起始块高亮选中尾部、中间块整块高亮、结束块高亮选中开头；渲染时优先按起止锚点绘制，锚点缺失或失效时退回按选中文本匹配，同一选区再次选择“高亮”会取消已有高亮。长按或右键正文里的高亮或笔记打开上下文菜单，可复制文字、添加或编辑笔记、删除标注。
- 图片：正文图片点击进入全屏、可缩放（最大 4×）预览；宽高都不超过行高的小图留在行内，其余图片作为原子块参与排版。
- 链接：章内/跨章链接、锚点与脚注回跳；外链交给系统打开；点击有触感反馈；长按或右键使用系统上下文菜单执行“打开/跳转”或“复制链接”，不再使用自绘链接面板。
- 阅读进度按“章 + 章内比例”保存（400ms 防抖，切后台与退出时立即保存），打开时恢复并预读当前章；移动端状态栏与系统控件跟随阅读配色（自动时跟随系统深浅色），状态栏在隐藏 chrome 时一并隐藏。

### EPUB 与 TXT

- **EPUB**：解析 ZIP / container / OPF / spine，读取 EPUB 3 导航文档或 EPUB 2 NCX 目录（保留锚点）；合并章节内 `<style>`、`<link rel="stylesheet">` 与 `@import`（最多 8 层）为章节样式包；提取 `@font-face` 字体并运行时注册；支持 SVG 与内联 SVG；封面取 EPUB 3 `cover-image`、EPUB 2 `meta name="cover"` 或命名规则。
- 原生平台（有 `process.dataDir`）走 **Rust 流式导入**：整本 EPUB 复制为 `source.epub`，先读元数据，再逐章/逐字体写盘；图片尺寸只读 ZIP 条目开头最多 64 KiB 取得，封面在导入时解压，其余图片字节在首次用到时按需解压，不把整本 EPUB 读进内存。
- Web 或无数据目录时退回 JS 解析：`src/zip.ts` 读 ZIP，解压优先用平台 `zlib` / 浏览器 `DecompressionStream`，最后回退纯 TS 的 `src/inflate.ts`。
- **TXT**：识别 UTF-8（含 BOM）、UTF-16 LE/BE、GB18030，以及无平台解码器时的内置 GBK 码表；按“第…章/回/节/卷/篇/集/部/话/幕/折”、序章、楔子、番外、Chapter N 等标题分章，无标题时每约 9000 字分节，过滤书站广告与分隔线，保留较长前言。

### 全文搜索

- 原生 `QuireLayout.extractSearchText` 抽取纯文本与段落块区间（失败时退回简单去标签）；搜索前对文本做 NFKC、小写与空白归一，忽略零宽字符；空格分隔多关键词按 AND 匹配。
- 按 4 章一批扫描，300ms 防抖，可随时停止或改词重搜；结果按章渐进显示，每章索引缓存到 `books/<id>/search/<n>.json`（版本 3），内存最多缓存 80 章；默认最多保留 100 条命中，列表每次显示 80 条可“显示更多”。
- 片段高亮所有关键词，报告未收录（在线书尚未缓存）与读取失败章节数；点击结果跳转后临时高亮命中，分页与滚动模式都按 `blockId + blockOffset` 定位到具体行/页（无精确目标时退回章内比例）。搜索面板与阅读页浮条都支持上一个 / 下一个结果循环切换；清空搜索词或点击“清除”会同时移除正文里的搜索高亮。

### 书源、发现与订阅

- 通过 `quire-legado` 接入 Legado（阅读 3.0）书源引擎：链接预编译的 `legado-engine` v0.6.1 静态库（`build.rs` 首次构建时下载到 `~/.cache/quire-legado`，也可用 `LEGADO_ENGINE_LIB` 或同级仓库产物），引擎支持的目标上自动启用；Web 等无引擎目标会禁用搜索并提示。Windows 的预编译 `.lib` 由 `ext/quire-legado/windows_prebuilt.rs` 在本地处理：弱化与当前 Rust std 冲突的 `rust_eh_personality`，并把 QuickJS 相关 C 符号重命名为 `legado_qjs_*`，避免和 nsh 自带的 `rquickjs_sys` 冲突；处理结果以 `quickjs-symbols-v3` 标记缓存在同一目录，缓存损坏或升级库版本时删掉该目录或设置 `LEGADO_ENGINE_LIB` 即可。
- 导入书源 / 订阅源：粘贴 JSON、数组、带 `src=` 的分享链接或 Base64；引擎不可用时退回 JS 解析。管理面板按分组展示书源与订阅源，每行左侧用勾选框直接切换单条启用/禁用，禁用行整体置灰、选择模式批量分组/启用/停用/删除，以及按分组启用/禁用；分组由用户自行维护，“管理分组”可新建、重命名、删除分组，点击单条分组或批量“分组”可把来源移入已有或新分组（分组定义存本机 `quire.sourceGroups` / `quire.rssSourceGroups`，来源的分组字段随同步保存），每条书源可单独编辑需要变量或 Cookie 的配置、清除 Cookie、打开内置 WebView 完成网页登录并回传登录状态。分组和“测试全部”提供“测试连接”：优先检查发现分类，其次用关键词搜索（订阅源检查文章列表），有结果且无错误的源自动启用，无效或无结果的源自动禁用。
- **发现**拆成首页与两个 push 子页（`Select` 选择器、下拉刷新、不确定进度条、系统上下文菜单与触感反馈）：
  - 发现首页：无大标题；左上角书源选择按钮（移动端为系统菜单）、右上角搜索按钮与更多菜单（订阅、管理书源、导入书源）；列表头部是横向滚动分类 chips，随列表滚动；读取书源 `exploreUrl` 分类（JSON 或 `标题::URL` 行列表），分页加载更多。
  - 搜索页（push，inline 标题）：一行搜索框，右上角原生筛选菜单控制精确匹配、匹配范围、只看有封面与隐藏已在书架，并发 4 个启用书源（单次引擎调用 20s 超时），按 `bookUrl` 去重，书名/作者精确命中排在前面；渐进显示各源结果、进度与失败数，可停止；结果长按或右键可查看详情、复制书名或链接。
  - 订阅页（push，inline 标题）：一行订阅源/分类选择器；启用 RSS 源，读取 `sortUrl` 分类、文章列表分页、正文（`TextView` 渲染，或“在网页中打开”）；文章长按或右键可阅读、在网页中打开或复制链接。
- 书籍详情页：分组卡片展示封面、书名、作者与简介，加载使用不确定进度条；拉取详情与目录，标记 VIP/付费章节；章节长按或右键可复制章节标题；下载型书源（`bookSourceType: 3`）显示下载项，下载 TXT 后自动分章导入书架；可将在线书加入书架（保存书源引用、目录、封面 URL，不保存正文），操作带触感反馈。
- 在线阅读：打开在线书时按需抓取当前章并缓存到本机；需要登录、验证或网页渲染时，引擎返回浏览器请求，应用弹出内置 `WebView`（`SourceWebView`）完成操作并把页面/Cookie 回传引擎后重试（最多 4 轮）。失败时可在详情页或文章页用 WebView 打开原网页。

### 阅读统计

- 本地 `quire.stats` 记录前台活跃时长（10s 采样，忽略长间隔）、分页模式翻页数、章节切换数；每日目标可选 15 / 30 / 45 / 60 分钟。统计按本机设备 ID 分桶保存，聚合值由各设备桶求和；同步时按设备合并避免重复累计，重置统计会以 `resetAt` 清理旧设备数据。
- 统计页：目标进度环、累计/连续/翻页章节/藏书卡片、7 或 30 天阅读时长柱状图、14 天专注趋势、书架构成（EPUB / TXT / 在线）、24 小时阅读时段、12 周热力图、成就徽章、Top 6 排行、重置统计（保留目标）；统计随 WebDAV 同步。

### WebDAV 同步与云书

- 仅桌面与 iOS 开放（`platform.os` 为 web / android 时禁用，同步页显示不支持）；默认坚果云 `https://dav.jianguoyun.com/dav/`、文件夹 `quire-nsh`，可改服务器、账号、应用密码和文件夹。
- 只用标准 `GET` / `PUT` / `DELETE`，不列目录也不建文件夹：需先在 WebDAV 端建好文件夹。云端平铺存放 `catalog.json`（书架与在线书引用、进度、设置、书签/高亮/笔记、书源与订阅源、阅读统计、删除墓碑）、`blob-<sha256>`（整书内容包）、`cover-<bookId>`（封面）。
- 自动同步合并目录与封面：书架取并集，在线书引用与章节列表随书架行同步并把书源元数据写回本机；进度、标注、书源、订阅源、设置按条目时间取较新者，删除墓碑按 id + 时间防止旧设备把数据带回来；统计按设备桶合并；旧书清理云端 blob 与封面。正文默认不上传，需在书架菜单手动“备份到云端”；“释放本机内容”只删本机正文，保留进度、标注与封面缓存。
- 云状态与云书：书架显示 仅本机 / 本机·云 / 云端 / 无正文；打开无正文的云书时按 hash 下载整书内容包、校验 SHA-256 并写回本地，之后可离线阅读；未备份正文的云端行打开时提示先备份。
- 同步页：连接测试、进度条、停止、逐本失败原因、上次同步时间、启动时自动同步开关；配置与凭据存本机 KV `quire.sync`（当前 nsh 没有钥匙串 API）。

### 原生平台与持久化

- 移动端底部系统 TabBar（iOS 用 SF Symbols，Android 用项目 SVG），桌面顶部 Tabs；书架/发现/统计各自持有 `NavStack`，阅读页从来源标签页压栈，返回回到原标签页。
- iOS / macOS 按钮用 `glassEffect`（iOS 26 为系统 Liquid Glass），其他平台用半透明模糊；iOS 原生大标题与右上角 `UIBarButtonItem` 菜单，Android 使用系统菜单/弹窗；系统 `AlertDialog`、`ContextMenu`、`MenuButton`、选择菜单；安全区适配。
- 统计页交互使用 `Haptics`（仅移动端）。
- 持久化：书架、设置、书架视图、阅读进度、标注、统计、同步配置、书源与订阅源、云书封面缓存存键值存储；书的内容优先写入 `process.dataDir`，Web 与 headless 测试等没有数据目录时退回键值存储（`quire.book.<id>.*`）。

## 架构

- **TSX 外壳**：`App.tsx` 管理路由、标签页、书架状态、导入、同步、删除与元数据编辑；`Reader.tsx` 负责阅读器外壳与浮层，向 Rust 视图传 `chaptersJson`、增量章节 `chapterUpdateJson`（`{seq, chapter, html, css}`）、`settingsJson`、`paletteJson`、`annotationsJson`、`jumpJson` 与 `fontRevision`，并接收位置、需要章节、链接、图片、选区、高亮/笔记、翻页等事件。TSX 按需 `loadChapter` 返回 `{html, css}`：本地章节去脚本/样式、内联 SVG 转图片、图片重写为 `quire-img:<key>`，样式通过 `css` 字段交给 Rust；在线章节直接返回引擎产出的 HTML；图片解析为 data URL。图片尺寸由 Rust 向原生 `Image` 查询。
- **纯函数边界**：`types.ts` 定义共享模型；`settings.ts` 统一设置默认值与取值范围；`bookModel.ts` 负责书籍元数据、`BookMeta` 与阅读进度的编码/校验；`bookStorage.ts` 封装文件系统与键值存储两种内容后端；`statsModel.ts` 负责统计页的聚合、排行、成就与图表序列推导；`search.ts`、`reader/searchState.ts`、`reader/history.ts`、`dedupe.ts`、`shelf.ts`、`reading.ts`、`legado/sourceJson.ts` 与 `sync.ts` 的合并/同步计划都是纯函数或纯数据转换，IO 与界面只负责调用它们。阅读器浮层集中放在 `reader/ReaderPanels.tsx`，`Reader.tsx` 只保留阅读状态与事件编排；统计页的展示面板与图表组件拆在 `statsPanels.tsx` / `statsCharts.tsx`。
- **`quire-layout`**：HTML → arena → CSS 级联（UA 默认样式、按最右复合选择器建规则索引、CSS 变量、`@media` 宽高/print/speech）→ richflow 流式布局（块盒、行盒、图片、列表、表格、ruby、锚点、文本块）→ 生成原生 `Text` 测量请求；测量结果回传后完成最终布局与分页（`break-before/after/inside`、标题跟随、表格行跨页；孤行寡行默认交给贪心铺满，仅按书中 CSS 显式 `orphans`/`widows` 调整）。HTML 解析与级联结果按 html + 排版参数缓存（16 项），供测量与布局两遍复用。`richflow/` 按职责拆为 `style.rs`（基础样式与设置）、`selector.rs`（选择器解析/匹配）、`css.rs`（声明、规则与级联）、`inline.rs`（行内节点）、`types.rs`（布局输出模型）、`json.rs`（样式/结果序列化）、`layout.rs`（块级排版与表格）、`output.rs`（分页与输出）、`introspect.rs`（图片源与搜索文本抽取），`mod.rs` 负责缓存与对外 API。`extractSearchText` 是唯一暴露给 JS 的模块函数，其余通过 Rust API 供 `quire-reader` 调用。
- **`quire-reader`**：纯 Rust 阅读视图。`chapter.rs` 的 `ChapterStore` 缓存每章原始 HTML、布局结果、页计划与 `RenderIndex`，按排版键（字号、行距、段间距、字体、宽高、字体修订、是否分页）整体失效；主题、翻页动画、标注和高亮不参与排版键；图片尺寸到达时只失效引用该图的章节。`host.rs` 统一分页/滚动共用的跳转参数解析、章节计数、重建 effect 绑定、页边距、交互事件抑制与页面处理器；`render.rs` 统一选区文本定位与 `SelectionPayload` 输出。`measure.rs` 用隐藏的原生 `Text` 层分批（每批 24 个）测量真实行盒，批间自动推进，整章完成后才唤醒视图重建。`RenderIndex` 按 y 建立 boxes / images / blocks 索引与分页页桶，翻页和滚动只取可见图元；滚动模式以 512pt 对齐渲染窗口并带 500pt 预渲染。分页与滚动各自持有 `ChapterStore`，切换模式会挂载另一视图并按当前章位置重排。
- **性能回归**：`tests/ReaderPerformance.test.tsx` 用 `app.workCounts()` 断言：切换主题 `textMeasures` 增量为 0；同一渲染块内滚动 `ops / commits / mountItems / layouts / textMeasures` 增量均为 0；翻页与搜索跳转 `textMeasures` 增量不超过 8。

## 存储布局

```
<dataDir>/books/<id>/meta.json       标题、作者、格式、目录、章节标题、图片/字体元数据、封面、在线书引用
<dataDir>/books/<id>/<n>.html        每章原始 HTML
<dataDir>/books/<id>/<n>.css         每章合并后的样式包
<dataDir>/books/<id>/img/<key>       每张图片一份（含封面）
<dataDir>/books/<id>/font/<key>      书内 @font-face 字体
<dataDir>/books/<id>/source.epub     原生流式导入保留的源文件，用于按需解压图片
<dataDir>/books/<id>/search/<n>.json 每章派生搜索索引
<dataDir>/source-download/<...>.txt  下载型书源临时文件（导入后删除）
```

键值存储（Web / headless 或没有数据目录时内容也落在这里）：

| 键 | 内容 |
|---|---|
| `quire.index` / `quire.shelf.view` | 书架行 / 网格-列表与排序 |
| `quire.settings` | 阅读设置 |
| `quire.progress.<id>` / `quire.annotations.<id>` | 阅读进度 / 书签、高亮、笔记 |
| `quire.annotations.removed` | 标注删除墓碑 |
| `quire.stats` / `quire.stats.device` / `quire.sync` | 阅读统计（含设备桶） / 本机设备 ID / WebDAV 配置、墓碑、同步状态 |
| `quire.sources` / `quire.rssSources` | 书源 / 订阅源（含条目更新时间） |
| `quire.sourceGroups` / `quire.rssSourceGroups` | 用户定义的本地分组列表 |
| `quire.sources.removed` / `quire.rssSources.removed` | 书源 / 订阅源删除墓碑 |
| `quire.cover.<id>` | 云书或已编辑封面的缓存 |
| `quire.book.<id>.meta` `.ch.<n>` `.css.<n>` `.img.<key>` `.font.<key>` | 无数据目录时的书内容回退 |

## 运行、测试与打包

```sh
nsh run                         # 本机原生窗口（Linux 为 GTK）
nsh run --target web            # 浏览器
nsh check                       # 类型检查 + Rust crate 检查
nsh test                        # 全部测试：tests/ 界面测试 + src/ 单元测试 + Rust crate 测试
nsh test tests                  # 只跑界面/端到端测试
nsh package --target web        # 静态站点；android / macos / windows / linux 等同理
nsh package --target ios --out <dir>   # 不加 --sign 得到未签名 .app
```

- `scripts/worktree.sh <branch> [name]`：在仓库同级创建 worktree，复制 `.nsh/` 并改写绝对路径、硬链接克隆 `target/` 以复用编译缓存；用完后 `git worktree remove` 并删除分支。
- `scripts/download-ipa.sh`：用 `gh` 从 GitHub Actions 下载 `quire-nsh-unsigned-ipa` 产物（默认 `main` 最近一次成功运行，可用 `--run`、`--out`、`--mirror`、`--direct`），默认保存到 WSL 的 Windows 下载目录或 `~/Downloads`。
- CI：`.github/workflows/ios-unsigned.yml` 在 `macos-26` 上由 `workflow_dispatch` 或 `v*` 标签触发；缓存 Cargo registry、`~/.cache/quire-legado` 与 Rust 构建产物，安装 nsh 与 `aarch64-apple-ios` 目标，执行 `nsh package --target ios` 生成未签名 `.app`，校验 `DTSDKName` 为 iOS 26+（Liquid Glass），封装成 `quire-nsh-unsigned.ipa` 并上传产物（需自行签名安装）。

## nsh.json

`nsh.json` 声明应用元数据、`fileTypes`、桌面窗口/启动屏与 `capabilities`。`id` 目前是占位的 `com.example.quirensh`，正式打包前需替换；`dependencies` 以本地 `path` 引用四个 Rust crate，`nsh.lock`（version 2）锁定它们。

| 配置 | 当前值 | 运行时作用 |
|---|---|---|
| `capabilities.network.hosts` | `["*"]` | WebDAV `fetch`、远程封面与在线章节图片；书源引擎自身的 HTTP 由原生库发起 |
| `capabilities.webview.hosts` | `["*"]` | 书源登录/验证/网页抓取 WebView 与“在网页中打开” |
| `capabilities.fs.read/write` | `["${dataDir}"]` | 读写书文件、搜索缓存与下载临时文件；系统打开/拖入的 TXT 路径若在授权外会读取失败，应用内选择器不受限 |
| `capabilities.picker` | `true` | 导入书籍（`Picker.pickFiles`）与选择封面（`Picker.pickImages`） |
| `capabilities.clipboard` | `true` | 复制链接地址；系统选区菜单的复制不需要该权限 |
| `capabilities.statusBar` | `true` | 阅读页按主题切换状态栏前景色并在隐藏 chrome 时隐藏状态栏；顶层 `statusBar.foreground: "auto"` 是默认样式 |
| `capabilities.openUrl.schemes` | `http` `https` `mailto` `tel` | 系统打开正文外链；`www.` 与 `//` 链接会补全为 `https:` |
| `fileTypes` | EPUB（`epub` / `application/epub+zip` / `org.idpf.epub-container`）、Text（`txt` / `text/plain` / `public.plain-text`），均为 `viewer` | 打包后在原生平台声明“用 Quire 打开”（Web 不声明），文件经 `Application.on("openFiles")` 导入 |
| `window` / `ios` / `android` | 窗口 800×600；`ITSAppUsesNonExemptEncryption: false`；启动屏背景浅 `#ffffff` / 深 `#131316` | 桌面默认窗口、iOS Info.plist 与 iOS/Android 启动屏 |

`capabilities` 存在时未列出的能力一律拒绝：去掉 `network` 后同步与远程图片失败；去掉 `picker` 后导入/选封面报权限错误；去掉 `fs` 后原生平台导入与写盘会报权限错误（没有数据目录的 Web/headless 仍走键值存储）；去掉 `webview` 后书源登录与网页抓取失败；去掉 `openUrl` 后外链打不开；去掉 `statusBar` 后状态栏不再跟随主题。

## 代码结构

```
App.tsx                       入口：NavStack 路由、Tabs/TabBar、书架状态、导入/同步/删除/元数据
src/Library.tsx               书架（网格/列表、排序、封面、菜单）
src/BookEditSheet.tsx         编辑书名、作者、封面
src/Reader.tsx                阅读器外壳：悬浮 chrome、进度、统计与浮层编排
src/reader/ReaderSettings.tsx 阅读设置面板
src/reader/ReaderChrome.tsx   阅读器顶部/底部悬浮控件
src/reader/ReaderPanels.tsx   目录、搜索、书签/笔记、标注详情、图片预览浮层
src/reader/searchState.ts     阅读器搜索状态与摘要纯函数
src/reader/history.ts         阅读导航历史纯函数
src/reading.ts                位置/跳转/链接解析、TXT 章节标题
src/search.ts                 全文搜索：抽取、归一化、分批扫描、片段高亮
src/annotations.ts            书签、高亮、笔记的本地存储
src/stats.ts                  阅读统计模型、聚合与格式化
src/statsModel.ts             统计页纯函数：排行、成就、卡片、图表序列与提示文案
src/StatsPage.tsx             统计页状态与布局编排
src/statsPanels.tsx           统计页报告卡、概览卡、热力图、成就与排行面板
src/statsCharts.tsx           统计页阅读时长、趋势、格式构成与时段图表
src/DiscoverPage.tsx          发现页：书源搜索、发现分类、RSS 订阅
src/discover/                 书源导入/管理/变量与 Cookie 会话、书籍详情页、内置 WebView、列表状态组件
src/legado/                   Legado 引擎适配、书源/订阅源存储、源 JSON 解析、搜索/发现/RSS、浏览器桥
src/SyncPage.tsx / src/sync.ts / src/syncRun.ts / src/webdav.ts  同步页、合并与内容包、执行、WebDAV 客户端
src/store.ts                  持久化入口：书架索引、拆分书内容、搜索缓存、导入、元数据、封面
src/bookModel.ts              书籍元数据/进度编解码与校验
src/bookStorage.ts            书内容的文件系统/键值存储后端
src/settings.ts               阅读设置默认值与范围归一化
src/importing.ts              选择器/系统打开/拖放的统一导入入口
src/epub.ts / src/nativeEpub.ts / src/txt.ts / src/text.ts / src/zip.ts / src/inflate.ts
                              EPUB 解析与原生流式导入、TXT 分章、编码与 HTML 工具、ZIP/DEFLATE
src/chapterPipeline.ts / src/fonts.ts / src/imageSize.ts
                              章节展示管线、字体注册、图片尺寸
src/pack.ts / src/dedupe.ts / src/hash.ts  内容包、重复检测、SHA-256
src/types.ts / src/theme.ts / src/gbk-table.ts / src/shelf.ts
src/ui/                       Page、Sheet、CenterDialog、FullscreenDialog、IconButton、Card、Field、BookCover、EmptyState、Loading、Haptics 等
src/icons/*.svg               界面图标
ext/quire-layout/             原生排版引擎：lib.rs（模块导出 + Rust API）、richflow/（按样式、选择器、CSS、行内、布局、输出与搜索抽取拆分）、measure.rs（测量结果解析）
ext/quire-reader/             纯 Rust 阅读视图：lib.rs、host.rs（视图共用协议与处理器）、chapter.rs（章节缓存/失效）、measure.rs（批量测量层）、paged.rs、scroll.rs、render.rs（绘制与 RenderIndex）
ext/quire-epub/               原生文件与 ZIP 访问：流式导入、按需解压、图片尺寸、SHA-256
ext/quire-legado/             Legado 引擎 FFI：lib.rs（模块接口）、build.rs（下载/链接预编译库）、windows_prebuilt.rs（Windows 预编译 `.lib` 符号修补）
tests/                        界面/端到端测试：App、ReaderFeatures、ReaderScrollStability、ReaderPerformance、Shelf、Stats、Sync 与 testStorage.ts
src/**/*.test.ts              src 下的单元测试（导入、存储、搜索、同步、WebDAV、书源规则等）
src/fixtures/sample-epub.ts   测试用 EPUB 夹具
```

`nsh test` 会运行 `tests/` 下的界面测试（每个测试用 `nsh/test` 打开 `App.tsx` 的 headless 实例）、`src/` 下的单元测试，以及各 Rust crate 的 `cargo test`；`nsh test tests` 只跑界面测试。

## 已知限制

- 书中 CSS 是子集：不支持浮动绕排（`float: right` 只用于块图片右对齐）、`shape-outside`、`border-collapse`、`rowspan`、表格自动列宽（`colspan` 仅按列宽相加）、竖排与多栏、`display: flex/grid`（按块处理）、绝对/固定定位、`background-image` 与渐变；复杂页面会退化为块级或近似排版。
- `@media` 只判断宽高与 print/speech；`prefers-color-scheme: dark` 恒为不匹配，因为阅读主题在绘制期映射、不重新排版，书中暗色配色规则不会随主题切换重新求值。
- 分页还不是完整浏览器级分页：没有页面 DP 优化、自动断词、中文标点悬挂和全部断页长尾规则；超高的单行、超大图片或不可拆块可能被页底裁切。
- 选区与标注：选区局限于当前页或当前挂载的章节片段，不能跨页/跨章保留（同一页/片段内可跨多个文本块）；高亮/笔记优先按选区映射出的起止 `blockId + blockOffset` 精确锚定，锚点缺失或失效时退回按选中文本在块内匹配（同一文本多处出现可能标到靠前一处或匹配多个块）；批注列表只能查看、跳转、删除，添加或编辑笔记需点击正文高亮或从新选区选择“笔记”。Web 端只显示浏览器自带选区菜单，无法从选区新建高亮/笔记（书签仍可用，已有标注正常绘制）。
- 未内置中文字体，也没有缺字诊断；使用系统字体族与书内 `@font-face`。未接入系统分享面板。
- WebDAV 同步仅在桌面与 iOS 开放（代码中 Web 与 Android 被禁用）；文件夹需预先在服务器建好；只支持 GET/PUT/DELETE；凭据明文存本机键值存储，不要在共用设备上保存。自动同步不上传正文；在线书同步书源引用与章节列表，正文仍按需在线抓取并只缓存到本机，手动备份也只打包本机已抓取的章节。
- 书源引擎依赖预编译 `legado-engine`：Web 及未发布对应静态库的目标不可用；需要登录/验证的书源依赖平台 WebView，平台不支持时这类请求会失败；站点改版会导致书源失效；搜索每个书源只取第一页，单次引擎调用 20s 超时、4 路并发；下载型书源只支持 TXT 导入；漫画类书源没有专门的图片阅读模式。
- 在线书按需抓章节，搜索只覆盖已缓存到本机的章节，未缓存章节计为“未收录”。
- 导入与存储：TXT 和 Web 端 EPUB 在 JS 线程整本解析（TXT 按路径读取受 `fs/promises` 64 MiB 上限约束）；原生 EPUB 走 Rust 流式导入。加密 ZIP/EPUB 不支持（无密码输入）；ZIP64 仅在原生 Rust 路径可用，Web 的 `src/zip.ts` 不支持。Web/headless 的键值存储上限约 5 MB，图片以 base64 存入（约大 1/3），图多的大书可能存不下；原生平台的 JS 写入路径单文件上限 8 MiB（JS 解析导入、云端内容包下载写盘等），原生流式 EPUB 导入不受此限。
- 首次打开或跳转到尚未排版的章节时，分页模式显示“正在排版…”，滚动模式在章节就绪前显示空白；改字号/尺寸要等原生文本测量批次完成后才换上新排版。
- 统计中翻页数只统计分页模式翻页，滚动模式只累计时长与章节切换；统计按设备分桶同步，重置统计会用本机重置时间清理旧设备桶，离线设备在重置时间之后新写入的本地桶仍会保留。
- 应用 `id` 仍为占位值 `com.example.quirensh`；仓库只有未签名 iOS IPA 的 CI 流程，签名发布与其他平台打包需手动完成。
