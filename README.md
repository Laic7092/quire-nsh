# Quire · 阅读器

一个用 [nsh](https://nsh.dev) 写的原生阅读器，支持 **EPUB** 与 **TXT**。
界面、文本排版、翻章、目录、设置全部是原生视图（`View` / `Scroll` / `List` / `Text` / `Image`），
没有 WebView，也没有 HTML 运行时。正文由项目自己的 DOM/CSS/流式排版引擎布局，
原生 `<Text>` 只承担断行、整形和测量，`<View>` / `<Image>` 负责盒模型和图片的绘制。

## 阅读方式

- **无缝滚动**：整本书是一条连续的滚动列表，一章接着一章（章节之间只有一点空白），
  没有“读完一章再点下一章”的停顿。列表只渲染和测量视口附近的章节。
- **分页**：一屏一页，左右滑动（iOS / Android 是原生分页滚动）或点屏幕两侧翻页；
  当前章前后各预排相邻章节，章节头尾可以在同一个横向分页列表里连续滑动过去，
  章末再往前就进入下一章，章首往回就落到上一章的最后一页，不用重新排版等待。
  页尾显示“第 n / 共 m 页”。翻页动画在「Aa → 翻页动画」里选：
  **滑动**是整个页面滑动、下一页从底下层叠露出的覆盖式翻页，
  **淡入淡出**是上下两页原地的交叉淡入；切换动画不会重新分页。

两种模式随时在「Aa → 翻页方式」里切换，切换时保留当前的章和阅读位置。
阅读界面的 chrome 没有横贯的顶栏和底栏：返回、目录、阅读设置都是 44pt 的 SVG 图标悬浮
玻璃按钮（iOS 26 用系统 Liquid Glass，其他平台用半透明模糊），底部进度胶囊也只在需要时
浮在文字上（翻页靠滑动和点击屏幕两侧）。分页模式的每一页都铺满整个屏幕（包括安全区），
页头的书名和页尾的章节、页码、百分比真实地属于该页，翻页时跟着页面一起滑动（不是浮层）；
正文排在页头页尾之间的固定版心内，不遮挡正文。无缝滚动模式正文也占满整屏，通过列表
content inset 避开刘海，滚动时文字可以进入状态栏和 Home 指示条后面的区域，控件浮在文字上。
显示/隐藏只控制那几个悬浮按钮，不改变正文区域尺寸（分页的页头页尾空间始终保留），所以不会
触发重新排版或重新分页。

滚动和分页共用同一份排版结果：一章先按盒模型排成一条连续的纵向流（块盒、行盒、图片、
表格、锚点都有精确坐标），滚动模式直接渲染整条流，分页模式只按行/表格行边界算出每页
的纵向窗口，再用裁剪窗口显示同一条流。切页不会重新断行、重新两端对齐，也不会把含
`<br>`、行内图片或脚注引用的段落退化成原子块。页面规则保留孤行寡行、标题跟随、
`break-before/after/inside`，表格按行跨页；段与段之间只按用户设置的段间距留白，不为了
页底齐平拉伸段后空隙。每页只挂载可见窗口内的图元，选中、链接和旁白都只读到当前页。

## 功能

- **书架**：原生大标题 + 原生侧滑返回；右上角「显示与排序」切换网格 / 列表，
  按最近阅读 / 书名 / 作者名 / 手动排序，并记住选择。网格只有封面、进度和云状态图标；
  没有封面时按书名生成书脊颜色和居中书名，列表显示小封面、书名、作者与进度。
  可多选导入；长按封面（桌面右键）出系统菜单删除，确认框是系统原生的；也可以把 EPUB / TXT
  从文件 App、桌面或浏览器拖到书架上。
- **EPUB**：解析 ZIP / OPF / spine，读取 EPUB 3 的导航文档或 EPUB 2 的 NCX 目录；
  导入时保留章节 XHTML，并把 `<style>`、`<link rel="stylesheet">`、`@import`
  合并后的 CSS 随章节保存；同时收集 `@font-face` 字体文件和图片（不再有全书/单图大小上限，
  支持 SVG）。阅读时按完整 CSS 子集计算样式：盒模型（margin/padding/border/背景/宽高）、
  字体与 `@font-face`、`text-indent`、`letter-spacing`、`text-transform`、对齐、列表符号、
  表格列宽与边框、伪元素、选择器（含 `nth-child`、`:is`/`:where`、`:not`）、
  `@media`（宽度、横竖屏、`prefers-color-scheme`）、CSS 变量和简单 `calc()`；
  标题按 `h1`–`h6` 与 CSS 字号分级；文内图片、上下标、ruby、脚注引用留在行内流里；
  `#id` 锚点、目录锚点、脚注回跳和搜索命中都能定位到具体行/页。
  取 EPUB 3 的 `cover-image` / EPUB 2 的 `meta name="cover"` 作书架封面；
  同一张图片按路径只存一份，显示某章时再解析成 data URL；文内链接可在章之间跳转。
- **TXT**：自动识别 UTF-8（含 BOM）、UTF-16、GBK/GB18030 编码；
  按「第…章 / 序章 / 番外 / Chapter N」等标题分章，没有标题时按长度分节；
  自动丢掉书站留下的横幅和广告行。
- **阅读**：字号、行距、左右页边距、段间距、字体（原书 / 衬线 / 无衬线）、
  纸白 / 米黄 / 夜间三种配色；
  分页翻页动画（层叠滑动 / 淡入淡出）；
  图标式悬浮控件；章节目录；
  阅读位置（章 + 章内进度）自动保存并恢复；长按正文可选中、复制；正文外链在系统浏览器打开。
- **全文搜索**：按章抽取纯文本并缓存，输入时防抖增量搜索、可随时停止或改词重搜；
  忽略大小写与全角/半角差异，空格分隔多关键词（AND），片段高亮命中；
  结果按章节渐进显示、可继续加载更多，并报告未收录或读取失败的章节。
  点结果跳转后临时高亮命中；分页模式按块和行定位到具体页；
  派生搜索索引只缓存在本机书目录，不参与 WebDAV 同步。
- **原生细节**：书架和阅读器是 `NavStack` / `NavPage`，iOS 侧滑返回、Android 返回键、
  桌面 Esc / 浏览器后退都能退出阅读；iOS / Android 的状态栏、弹窗、选择菜单和表单控件
  跟随阅读主题；翻页、换章、选择、导入和删除有系统触感；书架用虚拟化 `List`，
  封面菜单是 `UIContextMenu` / Android 系统菜单（桌面和 Web 退回原生弹出菜单）。
- **持久化**：书架、设置和书架显示方式存在 App 的键值存储里；一本书拆成很小的 meta、每章一个文件、
  每张图片一个文件，打开时只读 meta 和当前章。桌面 / 手机写入 App 数据目录，
  没有数据目录时（Web、headless 测试）退回键值存储。
- **WebDAV 同步**：书架右上角的云图标进「同步」。默认坚果云（`dav.jianguoyun.com/dav/`），
  文件夹 `quire-nsh`，也可以换成自己的 WebDAV 服务器；默认只同步书架、阅读进度、
  排版设置、删除墓碑和封面，**不上传书的正文**。云端在 `quire-nsh` 里平铺存放
  `catalog.json`、`blob-<sha256>`、`cover-<id>`，同一本书只传一次。
  书架上每本书的进度行右侧有云状态图标（云 / 云斜线，读屏标签为 `仅本机` / `本机·云` / `云端` / `无正文`）；
  长按菜单里可以手动「备份到云端」或「释放本机内容」（保留云端备份、阅读进度和封面），
  换设备后书架先出现云端的书，点开时才下载正文。同步只用标准 `GET` / `PUT` / `DELETE`，
  所以需要先在 WebDAV 里新建好 `quire-nsh` 文件夹（默认设置，首次建一次即可）。
  同步页有连接测试、进度、停止、逐本书的失败原因和启动时自动同步。
- 适配安全区，桌面、手机、Web 共用同一套 TSX。

## 视图驱动，不是 O(全书)

排版和测量只发生在真正显示的视图上：

- 滚动模式用 `List` 的虚拟化：章节是行，只有视口附近的行存在、被 `TextView` 排版；
  其余章节只有高度估算。跳章用 `scrollToIndex`，当前章和章内位置由
  `measureScrollPosition()` 读出，不会遍历全书。
- 分页模式把**当前章和相邻章节**拆成页，由离屏测量视图量出每块的高度；
  相邻章在后台预排版后接进同一个横向原生分页容器（只挂载当前页前后几页，其余用占位），
  跨章翻页只改滚动偏移；每页的层叠滑动或淡入淡出由 `scrollValue` 驱动的原生变换完成，
  JS 不参与每一帧。换字号或换行距时才重新分页。
- 分页结果按“章 + 尺寸 + 字号 + 行距”缓存，来回翻章不会重复测量。
- 阅读进度保存的是“第几章 + 章内比例”，与窗口大小、字号无关。

打开书也只读 meta 和当前章（以及滚动时进入视口的章），不会把全书读进内存；
导入时仍然要把整本书解析成章节（TXT 分章、EPUB 解压），这是一次性的工作。

## 书的存储布局

```
books/<id>/meta.json      标题、作者、目录、章节标题、图片的 MIME、封面 key（很小）
books/<id>/0.html         每章原始 HTML
books/<id>/1.html
books/<id>/img/<key>      每张图片只存一份（封面也在这里）；HTML 里是 <img src="quire-img:<key>">
```

打开时 `loadBook` 只读 `meta.json`；`loadChapter` 读当前章，并把 `quire-img:` 换成
data URL。旧的“整本一个 JSON”布局仍然能读，新导入走新布局。Web / headless 没有数据目录，
同样的结构落在键值存储的 `quire.book.<id>.meta`、`.ch.<n>`、`.img.<key>` 上。

## 运行

```sh
nsh run              # 本机原生窗口（Linux 上是 GTK）
nsh run --target web # 浏览器
nsh test             # headless 测试
nsh test bench/paged.test.tsx -v  # 分页性能基准（headless，仅作相对对比）
nsh test bench/paged.test.tsx --target windows --fps -v  # Windows 真机帧统计
nsh check            # 类型检查
nsh package          # 打包安装包
```

`nsh.json` 里声明了 `picker`（选文件）、`statusBar`（状态栏跟随主题）、
`openUrl`（打开正文外链）、`fs`（读写 `${dataDir}`）和 `network`（WebDAV 同步）几项能力，
分别用于导入书籍、夜间模式的状态栏、外链、把书的内容写到 App 数据目录和同步。删除这些项仍可运行，
但导入按钮会报权限错误、外链打不开、状态栏不跟随主题、同步请求会被拒绝，内容只能存进键值存储。
`fileTypes` 让系统把 EPUB / TXT 交给 Quire 打开（文件 App、Safari、AirDrop、桌面双击），
应用会监听 `Application.on("openFiles")` 并直接导入。

## 代码结构

```
App.tsx               应用入口：NavStack 路由、状态与页面组合
src/Library.tsx       书架界面
src/ui/               统一 UI 层：Page 页面骨架、Sheet/CenterDialog/FullscreenDialog 弹窗、
                      IconButton/TextButton/Card/Field/EmptyState、玻璃材质与表单控件
src/importing.ts      导入：选文件、系统打开、拖放的统一读取入口
src/syncRun.ts        完整同步：执行 WebDAV 同步并把结果写回本地存储
src/Reader.tsx        阅读界面的外壳：悬浮 chrome、章节目录、进度保存
src/reader/ReaderSettings.tsx  阅读设置面板：翻页方式、背景主题与字号/行距/边距控制
src/Seamless.tsx      无缝滚动：按章虚拟化的 List，跨章连续滚动与位置恢复
src/Paged.tsx         分页：铺满屏幕的横向原生分页容器、层叠滑动/淡入淡出、整页页头页尾、翻页接口
src/docstyle.ts       CSS 计算样式：盒模型、字体、颜色、列表、表格、断页、媒体查询与变量
src/flowlayout.ts     排版引擎：样式 DOM -> 盒/行内树 -> 测量请求 -> 连续流 + 断页单元
src/FlowRender.tsx    原生渲染：Text/View/Image 图元、测量组件、分页裁剪窗口
src/chaptercss.ts     章节样式包（随章节保存的 CSS）
src/fonts.ts          书内 @font-face 的运行时注册与字体族别名
src/flow.ts           旧版 TextView 文档拍平（保留给旧分页与测试）
src/layout.ts         旧版分页装箱（保留兼容与测试）
src/FlowText.tsx      旧版页面片段渲染（保留兼容与测试）
src/paginate.ts       旧版基于 TextView 高度测量的分页（保留兼容与测试）
src/reading.ts        两种模式共用的排版样式、章标题、位置类型
src/search.ts         全文搜索：纯文本抽取、归一化与位置映射、分批扫描、片段高亮
src/store.ts          持久化：书架索引、拆分后的书内容、派生搜索缓存、设置、阅读进度
src/sync.ts           同步：catalog/内容包、合并规则、墓碑、进度/封面同步
src/webdav.ts         WebDAV 客户端：仅用标准 HTTP 的 GET/PUT/DELETE（不依赖 PROPFIND/MKCOL）
src/SyncPage.tsx      同步页：状态、连接设置、测试连接、立即同步/停止、问题列表
src/types.ts          共享类型
src/theme.ts          阅读配色、封面配色与共用颜色常量、错误文案
src/epub.ts           EPUB 解析（container / OPF / spine / nav / NCX / 图片引用 / 样式表加载）
src/css.ts            EPUB CSS 子集：样式表、选择器、@media/@import 与层叠
src/htmlcss.ts        章节 XHTML 解析与归一化：套用 CSS 子集，输出 TextView 支持的语义 HTML
src/txt.ts            TXT 分章与段落
src/text.ts           编码识别（UTF-8 / UTF-16 / GBK）、HTML 工具、路径解析
src/gbk-table.ts      GBK 码表（生成的字符串，供没有 GBK 解码器的平台使用）
src/zip.ts            ZIP 目录与条目读取；解压走平台 zlib
src/inflate.ts        纯 TypeScript 的 DEFLATE 解压（Web 上没有 zlib 时的回退）
src/layout.test.ts    行盒分页与文档拍平的单元测试
src/paginate.test.ts  旧版分页单元测试
src/import.test.ts    解析层单元测试
bench/paged.test.tsx  分页性能基准（打开章节、翻页、纯解析/拍平/分页耗时）
src/store.test.ts     拆分存储与旧格式兼容的单元测试
App.test.tsx          界面的端到端测试（导入、阅读、目录、删除、两种模式、进度恢复）
```

## 已知限制

- ZIP64、加密 ZIP 不支持（普通 EPUB 不会用到）。
- 书中 CSS 仍是一个子集：浮动绕排、`shape-outside`、完整 `border-collapse`、
  `colspan/rowspan` 自动列宽、竖排/多栏、CSS grid/flex 和绝对定位尚未完整实现，
  复杂页面会退化为块级或简化的近似排版。
- 表格式阅读器仍以基础网格为主；超高的单行、单个大图或不可拆块可能被页底裁切。
- 还没有随包内置中文字体，也还没做缺字诊断；目前使用系统字体族和书内 `@font-face`。
- 跨页选择、脚注弹窗式预览、批注面板中的行内锚点编辑等交互尚未补齐。
- 性能基准在 headless 上跑时，`*_ms` 是测试步骤耗时（`turn_wait_ms` 还包含 `scrollToOffset({ animated: true })` 的测试引擎动画稳定时间，不是帧耗时），`layouts` / `textMeasures` 是确定性的实际布局工作量。
- Windows 真机帧统计看 `nsh::fps` 日志的 `frame`（avg/p50/p95/max，单位 ms）与 `over`（超过刷新间隔的帧占比）；按移动端约为桌面 10 倍的保守估计，`frame` 的 avg/p95 × 10 需不超过 7ms，`over` 应为 0%。
- 系统“用 Quire 打开”的文件需要在 `fs.read` 授权范围内；授权外会提示读取失败，
  仍可从应用内文件选择器导入。
- 系统分享面板（`nsh-extra` 的 `Share`）尚未接入。
- 分页已经是连续流的行级裁剪，但还不是完整浏览器级分页：页面 DP 优化、
  自动 hyphenation 词典、中文标点悬挂和所有 CSS 分页断点的长尾规则还没做全。
- 分页测量在 JS/原生排版线程上做一次性的离屏布局；一章很长或字号刚改时，
  会短暂显示“正在排版…”。
- 搜索命中在分页模式定位到块所在的具体页，在无缝滚动模式仍用章内字符比例估算滚动位置，
  并用命中文本的临时高亮帮助确认；在线书只搜索本机已有（已下载）的章节，未下载章节会提示未收录。
- 键值存储上限约 5 MB；在 Web 上导入图很多的大书仍可能存不下（图片在 KV 里是 base64，
  会比原文件大约三分之一），桌面和手机写入文件，没有这个问题。
- WebDAV 同步目前只在桌面和 iOS 上开放：Web 端受浏览器跨域限制，Android 版尚未开放。
  同步只用标准 `GET` / `PUT` / `DELETE`，因为 nsh 0.9.0 的 `fetch` 会拒绝 WebDAV 的
  `PROPFIND` / `MKCOL` 方法；因此文件夹（默认 `quire-nsh`）需要先在服务器上建好，
  同步不会再建子文件夹。同步凭据存在本机键值存储里（nsh 0.9.0 没有钥匙串接口），
  不要在多人的设备上保存。默认不上传正文，只在书架上手动备份；云端书在打开时
  下载整本内容包，下载后会写入本地存储，之后离线可读；释放本机内容只删正文，
  保留进度和封面缓存。只同步了书架还没备份正文的书在其它设备上显示为 `无正文`，
  打开时会提示先备份。
- 导入时整本书在 JS 线程解析；1～2 MB 的 TXT 在测试机上约 0.1～0.3 秒。实测解析本身只占几十毫秒，
  目前的耗时主要在分章落盘和原生排版测量上：导入按小批量并行写章节/图片，打开书籍时并行读取
  meta 与进度、预先读好当前章再进入阅读页，所以不需要为了解析把整条链路搬到 Rust。
- EPUB 解压走平台的 `zlib`（约 0.5 GB/s），Web 用浏览器的 `DecompressionStream`，
  两者都没有时才回退到纯 TypeScript 解压（约 1～3 MB/s）。
