# rNotepad

简体中文 | [English](README.en.md) | [日本語](README.ja.md)

轻量的 Windows 桌面文本 / Markdown / HTML 编辑器，使用 Rust + WebView2 实现，发布为单个 `rNotepad.exe`，无需安装。

![rNotepad 主界面：Markdown 阅读视图与大纲](docs/screenshots/main.png)

## 功能特性

### 文本与 Markdown
- 多标签页：新建、关闭、中键关闭、标签右键菜单、Ctrl+Tab 切换
- Markdown 三种模式：
  - 阅读视图（默认，GFM 渲染：标题、列表、任务列表、表格、引用、代码块、链接、图片）
  - 就地编辑（`F2`）：点击内容块直接编辑
  - 分屏编辑（`F3`）：左侧源码 + 右侧实时预览，可拖动分隔条
- 大纲侧栏：按标题自动生成，点击跳转
- 纯文本编辑：行号、当前行高亮、自动换行、Tab 行为（制表符 / 2·4·8 空格）、智能复制、缩放（50%–300%）、从右到左阅读顺序
- 查找 / 替换：区分大小写、全字匹配、正则表达式，阅读视图可查找
- 转到行（`Ctrl+G`）
- 差异预览（`Alt+D`）：对比当前内容与上次保存的差异
- 编码与行尾：UTF-8 / UTF-8 BOM / UTF-16 LE / UTF-16 BE / GBK / GB18030 / Big5 / Shift JIS / EUC-KR / Windows-1252；CRLF / LF / CR；打开时可自动识别编码
- 最近打开、可选「记忆打开的文件」会话恢复
- 拖放文件到窗口打开；命令行参数传入文件路径打开
- 二进制文件（`.exe` / `.dll` / `.png` / `.lnk` 等）：仿 Sublime Text 以十六进制视图打开并可修改保存（每行 16 字节、2 字节一组，带行号；状态栏显示「二进制」）；256 KB 以内以十六进制文本直接编辑（支持插入 / 删除字节与查找替换），保存时校验并写回字节；更大的文件按需分页加载、可一直滚动到末尾，点击字节的任一半字节可定位光标后输入十六进制数字覆盖修改，支持鼠标拖动选择字节（Shift+点击 / Shift+方向键扩展、双击选单字节、Ctrl+A 全选、Ctrl+C 复制选区，单次最多 4 MB）、撤销 / 重做、粘贴十六进制、Ctrl+H 等长替换（单处 / 全部替换，替换内容位数须与查找项一致，支持批量撤销）、查找、转到行、缩放与另存为；状态栏编码菜单的「重新打开并解码为」可强制按文本查看
- 超大文本文件（> 16 MB）：按需分页的只读预览（每 200 字符折行、带行号），200 MB 以上的单行文件也能立即打开；支持查找（F3 / Shift+F3 循环，最多 50,000 处）、转到行（按显示行号）、复制当前行 / 选中文本、缩放、右键菜单、重新打开并解码与会话恢复；只读预览不修改原文件

![分屏编辑：左侧源码 + 右侧实时预览](docs/screenshots/split.png)

### 语法高亮
- 按扩展名自动识别语言：JS / TS、Python、Rust、C / H / C++、Java、SQL、PowerShell、BAT / CMD、HTML / XML、CSS、JSON、YAML、TOML、INI / CFG / CONF、CSV、LOG
- 分屏源码（Markdown / HTML）与 HTML 源码编辑同样着色
- 深色 / 浅色主题各一套配色；设置 → 编辑器 → 「语法高亮」开关（默认开启）
- 大文件按可视区域窗口化着色（只渲染屏幕附近的行），2 MB / 9 万行的文件也能流畅着色与编辑

![语法高亮：JavaScript 代码着色](docs/screenshots/highlight.png)

### HTML 预览
- 打开 `.html` / `.htm` 默认进入预览视图
- `F2` 源码编辑、`F3` 分屏（源码 + 实时预览）、`Esc` 退出
- 相对路径的 CSS / JS / 图片 / 字体可正常加载（内置只读本地资源协议，仅允许访问当前 HTML 文件所在目录）
- 大纲：提取页面中的 h1–h6
- 设置 → 文件 → HTML 预览 → 「执行脚本」：关闭后预览在沙箱中运行、不执行页面脚本（默认开启）

![HTML 预览](docs/screenshots/html.png)

### 窗口与外观
- 无边框自绘标题栏，四边可拖动缩放
- 毛玻璃（背景模糊）半透明窗口，透明度滑杆 30%–100%，100% 恢复完全不透明
- 主题：深色 / 浅色 / 跟随系统；强调色可自定义
- 界面字体与字号（10–24）
- 界面语言：简体中文 / English / 日本語（设置 → 常规 → 语言，切换即时生效）
- 窗口位置与大小记忆（默认）/ 桌面居中；「总在顶层」开关；全屏（`F11`）

| 设置 | 毛玻璃透明（浅色主题） |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![毛玻璃透明](docs/screenshots/acrylic.png) |

### 文件关联与文件类型图标
- 28 个扩展名，每个扩展名独立 ProgID（`rNotepad.<扩展名>`），各自绑定专属图标
- 25 个文件类型图标（紫色文档轮廓 + 蓝色类型文字），内嵌在 exe 中，应用关联时写入 `%APPDATA%\rNotepad\icons`
- 成对扩展名共用图标：`.md` / `.markdown`（MD）、`.yaml` / `.yml`（YAML）、`.html` / `.htm`（HTML）
- 设置 → 文件关联：勾选扩展名后点「应用关联」，立即写入当前用户关联，并请求管理员权限写入系统级关联；同时写入 Windows 默认应用（UserChoice）与「已见过的新应用」记录，双击文件直接由 rNotepad 打开
- 设置与窗口状态保存到 `%APPDATA%\rNotepad\store.json`

![rNotepad 文件类型图标](docs/icons.png)

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+N` / `Ctrl+T` | 新建标签 |
| `Ctrl+O` | 打开文件 |
| `Ctrl+S` / `Ctrl+Shift+S` | 保存 / 另存为 |
| `Ctrl+W` | 关闭标签 |
| `Ctrl+Tab` | 下一个标签（加 `Shift` 上一个） |
| `Ctrl+1…9` | 切换到第 N 个标签 |
| `Ctrl+F` / `Ctrl+H` | 查找 / 替换 |
| `F3` / `Shift+F3` | 下一个 / 上一个匹配（Markdown/HTML 标签：切换分屏） |
| `Ctrl+G` | 转到行 |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 放大 / 缩小 / 恢复缩放 |
| `Ctrl+L` / `Ctrl+R` | 从左到右 / 从右到左阅读顺序（纯文本） |
| `F2` | Markdown 就地编辑 / HTML 源码编辑 |
| `F3` | Markdown / HTML 分屏编辑 |
| `Esc` | 退出编辑模式 / 关闭查找栏 / 关闭菜单 |
| `Alt+P` | 切换预览（Markdown / HTML） |
| `Alt+D` | 差异预览 |
| `Alt+R` | 替换（查找栏打开时） |
| `Ctrl+Alt+Enter` | 全部替换 |
| `F11` | 全屏 |

## 下载与构建

要求：Windows 10（1809+）/ Windows 11 x64，系统自带 WebView2 Runtime；Rust 工具链（edition 2024，Rust 1.85+）。

```powershell
# 调试构建
cargo build

# 发布构建（产物：target\release\rNotepad.exe）
cargo build --release

# 单元测试
cargo test --bin rNotepad

# 语法 / 文案 / 版本号 / 单元测试统一检查
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check_all.ps1

# 追加隐藏桌面回归（隔离 APPDATA，不干扰当前桌面与真实设置）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check_all.ps1 -Regression
```

发布时把 `target\release\rNotepad.exe` 复制为 `dist\rNotepad.exe`（单文件，文件名不带版本号）。版本号由 `python scripts\version_sync.py --set X.Y.Z` 同步到 `Cargo.toml` 与 `Cargo.lock`，并需与 `CHANGELOG.md` 顶部一致。

## 数据位置

| 内容 | 位置 |
| --- | --- |
| 设置 / 窗口状态 / 会话 | `%APPDATA%\rNotepad\store.json` |
| WebView2 用户数据 | `%LOCALAPPDATA%\rNotepad\WebView2` |
| 文件关联图标 | `%APPDATA%\rNotepad\icons` |
| 大文本会话草稿（未保存内容） | `%APPDATA%\rNotepad\session_drafts` |

程序目录不会产生额外文件。

## 项目结构

```
src/main.rs      主程序：窗口、WebView2、IPC、文件读写、编码、HTML 预览协议、文件关联
build.rs         把 assets/rnotepad.ico 转成 .res 并注入图标与版本资源（无需 rc.exe）
ui/index.html    页面骨架（构建时内嵌 CSS / JS / 设置快照 / 版本号）
ui/style.css     样式（主题变量、毛玻璃、布局）
ui/markdown.js   自包含 GFM Markdown 渲染器
ui/highlight.js  语法高亮（自包含词法分析器，无依赖）
ui/i18n.js       界面翻译词典（English / 日本語）
ui/app/          前端逻辑模块（基础/标签/十六进制/大文本/高亮/Markdown/查找/菜单/设置/更新会话/事件，构建时拼接）
assets/          图标资源（主图标 rnotepad.ico、25 个文件类型图标 ext_*.ico、48×48 RGBA 窗口图标）
dist/            发布产物目录（不纳入版本管理）
CHANGELOG.md     更新记录
scripts/         文案/版本检查、统一检查入口、隐藏桌面回归（scripts/regression）
```

## 实现要点

- 前端资源通过 `include_str!` 内嵌进可执行文件，页面与 Rust 之间用 IPC（`window.ipc.postMessage`）通信；设置与窗口状态由 Rust 写入 `store.json`。
- HTML 预览使用 wry 自定义协议 `rnp://`（页面中映射为 `http://rnp.localhost/p/<路径>`），请求路径经规范化后必须位于已登记的 HTML 文件所在目录，否则返回 403。
- 毛玻璃：透明窗口 + `SetWindowCompositionAttribute`（`ACCENT_ENABLE_BLURBEHIND`）+ CSS 半透明表面变量；透明度 100% 时关闭 accent 并恢复不透明配色。
- 文件关联：先写入当前用户关联（`HKCU\Software\Classes` 与 `UserChoice` 默认应用键），再通过 `--assoc-apply` 提权模式写入 `HKLM\Software\Classes`。
- 文件类型图标：25 个 `ext_*.ico`（10 档尺寸 16–256）用 `include_bytes!` 内嵌，程序启动或应用关联时写出到 `%APPDATA%\rNotepad\icons`，各扩展名 ProgID 的 `DefaultIcon` 指向对应图标。

## 更新记录

见 [CHANGELOG.md](CHANGELOG.md)。

## 致谢

- [Notepads](https://github.com/0x7c13/Notepads)：基础功能与交互参考
- mdview：Markdown 阅读 / 编辑交互参考
- [Lucide](https://lucide.dev/)：界面图标
- [Tabler Icons](https://tabler.io/icons)：文件类型图标模板（file-type-txt）
- [Fredoka](https://fonts.google.com/specimen/Fredoka)：文件类型图标文字字体（SIL Open Font License）
