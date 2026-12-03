# 键设 KeySkin

一个面向百度输入法 iOS `.bdi` / Android `.bds`、`.bda`，搜狗手机输入法 `.ssf` / `.mssf` 与手心输入法 `.sxi` 皮肤的可视化编辑器，支持 macOS、Windows 与 Android，并提供可在手机浏览器中使用的在线版本。它将皮肤文件、键盘布局、按键样式和图片资源集中到同一个实时预览工作流中，并提供新建、编辑、撤销/重做、保存、跨格式转换与分享能力。

桌面端采用文件导航、实时画布与属性检查器三栏布局；移动端改为可调节的上下分屏，方便在文件、画布和属性之间切换。界面支持浅色/深色模式、设备安全区与轻量毛玻璃效果，皮肤文件始终在本地处理。

## 在线版本

- 国内：[https://keyskin.work](https://keyskin.work)
- 海外：[https://rekazer0.github.io/keyskin/](https://rekazer0.github.io/keyskin/)

## 界面预览

### PC 端

<img width="1486" height="933" alt="image" src="https://github.com/user-attachments/assets/ce925c21-de60-4013-927a-af3fb42aea15" />
<img width="1486" height="933" alt="image" src="https://github.com/user-attachments/assets/d3d06640-bc4d-4fb6-8388-c4adbb195d62" />
<img width="1486" height="933" alt="image" src="https://github.com/user-attachments/assets/68daaf5b-d5b9-4e50-9d75-b359fd20336c" />



### 移动端

<p align="center">
  <img width="475" height="978" alt="image" src="https://github.com/user-attachments/assets/19b2e76f-adfb-4083-8006-55c5030d56f8" />
  <img width="455" height="969" alt="image" src="https://github.com/user-attachments/assets/a2e943ad-26cf-414c-a711-0efab44786c7" />
</p>

## 支持的格式

| 格式 | 打开 / 保存 | 可导出为 |
| --- | --- | --- |
| `.bdi` / `.bds` | 百度输入法 iOS / Android 经典皮肤，原地编辑并写回 | `.bdi`、`.bds`、`.bda`（含 iOS / Android 两种）、`.sxi`、`.ssf` |
| `.bda` | 百度输入法新版皮肤，按 `appearanceConfig` 识别 iOS / Android 家族 | `.bdi`、`.bds`、`.bda`（含 iOS / Android 两种）、`.sxi`、`.ssf` |
| `.ssf` / `.mssf` | 搜狗手机输入法皮肤，支持普通 ZIP 与加密容器，原地编辑并写回 | `.bdi`、`.bds`、`.bda`、`.ssf` |
| `.sxi` | 手心输入法皮肤，以 `skin.json` 为唯一数据源，原地编辑并写回 | `.bdi`、`.bds`、`.bda`、`.sxi` |

同一格式导出即另存；跨格式导出属于转换，搜狗、手心与百度皮肤之间的转换为实验性功能，导出前会列出可能降级的内容并等待确认。BDI/BDS 转新版 BDA 时使用官方面板布局，按键位置、自定义布局和手势可能无法保留。

## 主要特性

### 通用

- 打开、编辑并保存 `.bdi`、`.bds`、`.bda`、`.ssf` / `.mssf`、`.sxi`，也可从内置百度模板新建皮肤；保存时尽量保留未修改的文件、未知字段、ZIP 条目顺序、权限、时间扩展字段和原始压缩数据；
- 按当前格式自动显示可用的导出项；百度、搜狗与手心皮肤支持常用方向的转换导出（搜狗与手心之间不直接互转），并提供转换降级警告；
- 最近打开、可从源码目录重新打开皮肤、启动页模板与 `.bdi/.bds/.bda/.sxi` 文件关联（Finder / 资源管理器双击打开）；
- 百度官方 Android BDA 默认皮肤、官方 BDS 旧版皮肤、5 套互联网整理 BDS 皮肤、新建皮肤，以及撤销/重做和未保存保护；
- 新建、打开、保存、另存为和图片替换具有统一的进行中/成功/取消/失败反馈；文件错误会显示原生错误对话框；
- 可选择玻璃、马赛克、浅色、灰色或深色画布背景，并通过设置调整界面主题、密度、强调色和窗口材质。

部分内置皮肤来自互联网整理，如有侵权请联系作者下架。

### 百度皮肤（BDI / BDS / BDA）

- 按百度官方 protobuf 描述符解析 BDA 样式、面板、按键引用和资源 ID；结合安装包内的 1080 横竖屏基础几何显示各类布局，可编辑并保存按键图片 ID、字体、字号、文字颜色及包内 PNG，写回时保留未知 protobuf 字段；
- BDA 会按 `appearanceConfig`、面板集合和声音字段识别 iOS/Android 家族，可在 iOS 与 Android 两种 BDA 之间转换导出，而非仅修改 `SupportPlatform`；
- 自动识别九键、魔改九键和 26 键布局；
- 浅色/深色、竖屏/横屏实时预览；内置 iPhone 17 Pro、iPhone 17 Pro Max、Xiaomi 17、Pixel 10 Pro 与 Galaxy S25 Ultra 的厂商公布分辨率模板；
- 普通、按下/高亮、滑动方向和长按事件预览；交互预览中的字面按键可进入模拟输入区，可视化切换符号、数字、ABC 与 `Z+页面`，其他 `Fxx/Sxx` 只记录事件；
- 拖动、等宽、等高、对齐、分布和精确间距；
- 编辑显示文字、点击输入、上下左右滑和长按动作；编辑整体键盘高度、背景图片、背景透明色，以及按键背景/前景样式、字体、字号和正常/按下颜色；
- 多选按键后批量修改正常与按下图片；
- 动效可视化编辑：手心 `skin.json`、百度旧版 `anim.ini` 与 BDA `animationConfig` 在“资源配置”下都分成“动效设计”和“粒子设计”。检查器先列出全部动画，选中一个后显示播放器（示例按键或实际图片按真实参数播放，可暂停、拖动时间轴、循环和 ¼× 慢放，组合动画每个子动画一条轨道），再按变化、时间与循环、变换中心（粒子：发射、运动、外观）编辑参数，并列出哪些样式或绑定在播放它；手心与旧版可新建、复制动画，组合动画用列表增删排序。BDA 只定点写回 protobuf 字段，保留未识别的内容。BDA 导出为旧版皮肤时会把动效转换成 `anim.ini` 并写回样式引用，无法表达的效果会在导出前提示；
- 解析和编辑皮肤名称、描述、作者、版本、平台与深色模式信息；
- 在概览的默认或 3D 预览中按 Tab 切换整体、键盘背景、按键背景和按键前景；编辑模式下可将 PNG / PSD 拖到画布或使用图层菜单替换素材，不改变按键布局。BDA 素材按原生独立 PNG 写回；
- 提供面板复制和 iOS 26 透明背景适配工具；BDA 的 iOS 26 适配覆盖全部外观、主题与方向，保留按键样式，每次一步撤销；
- 保留注释、空行、字段顺序、未知字段和未修改资源。

### 搜狗皮肤（SSF / MSSF）

- 打开普通 ZIP 或以 `Skin` 加密容器（版本 3）封装的搜狗手机皮肤，自动识别分辨率目录、白天/夜间外观与可用键盘；电脑版搜狗候选窗皮肤会被明确拒绝；
- 按搜狗官方键盘结构预览拼音九键、拼音全键、14 键、双拼、五笔、笔画、粤语、英文等布局，并支持横竖屏与明暗外观；
- 在检查器中按搜狗语义编辑键盘背景、候选栏、输入码、符号列、按键背景/前景、文字颜色、按键动画配置与音效；共享默认样式可一键复制为单个按键独立样式；动画配置可编辑，但画布不播放按键动画；
- 支持从皮肤内置图片和音频资源中选择、试听，图片换图时保留九宫格拉伸参数，并在多选按键时批量修改共同属性；
- 搜狗皮肤不含按键位置，因此不能增删按键或修改几何，只改视觉；可转换为 BDI/BDS/BDA（实验性），按键动画、动态背景等无对应内容时会在导出前提示降级；
- 面板复制可把整套分辨率目录复制为新的屏宽（如 `1080/` → `720/`），图片、拉伸参数与像素值按屏宽缩放，并登记到 `time.ini` 与 `phoneTheme.ini`；图层素材替换写入对应背景或按键图层（每个分辨率目录各一份）；iOS 26 透明背景适配全部外观与分辨率的 `RootView` 和候选栏；
- 加密容器打开后会按普通 ZIP 编辑与保存，不再恢复加密；保存时只重写改动过的条目。

### 手心皮肤（SXI）

- 打开 `.sxi` 皮肤，兼容 Palm 原生的 `light/skin` 嵌套结构与编辑器导出的扁平结构，从 `skin.json` 生成布局、样式和切图预览；
- 覆盖拼音、英文、数字、符号、手写、表情等 60+ 种 Palm 面板类型，支持明暗外观、横竖屏、候选栏、气泡与按键状态预览；
- 可在源码面板直接编辑 `skin.json` 或对应 JSON 片段，保存仍写回 `skin.json`（包内存在 `info.json` 时同步其信息）；
- 检查器中可修改按键前景样式编号、选择图片样式与切片，并可新增图片样式后追加到前景引用；也可用 AI 设计按 JSON 片段调整样式；
- 面板复制按 `skin.json` 结构复制布局、方向、样式表或整套主题（可缩放）；图层素材替换把图片切片写入 `info` 与新样式；iOS 26 透明背景适配全部键盘与候选栏，三者都写回 `skin.json`，每次一步撤销；
- 布局与样式在检查器中是 `skin.json` 的只读视图，几何和按键结构请在源码面板编辑对应 JSON；可导出为 BDI/BDS/BDA（实验性）。

## 目录说明

| 路径 | 用途 |
| --- | --- |
| [`src/`](src/) | 前端源码，包含皮肤解析、渲染、格式转换与共享界面组件。 |
| [`src/app/`](src/app/) | 编辑器的状态、交互与各工作区逻辑；`wiring/` 负责启动时的事件绑定。 |
| [`src-tauri/`](src-tauri/) | Tauri 原生端的 Rust 代码、平台配置与打包资源。 |
| [`public/`](public/) | 随应用发布的静态资源，包括内置皮肤模板、字体和预览素材。 |
| [`tests/`](tests/) | 模块测试、专项流程测试与测试样本。 |
| [`scripts/`](scripts/) | 开发启动、构建辅助与界面快照等脚本。 |
| [`.github/workflows/`](.github/workflows/) | 自动构建、发布与在线版部署配置。 |

## 开发规范

动手前请完整阅读 [DESIGN.md](DESIGN.md) 和 [AGENTS.md](AGENTS.md)。前者是界面、交互、图标、动效和代码组织的统一标准，后者说明贡献者与 AI agent 必须遵守的开发和验证约定。

- 界面颜色、字号、圆角和动效时长使用 [`src/tokens.css`](src/tokens.css) 中的 token；优先复用 [`src/components.css`](src/components.css) 的 `.ui-*` 组件，图标统一从 [`src/icons.ts`](src/icons.ts) 取。不写 `!important`，不另开 CSS 文件做覆盖，不在 HTML 中写内联样式或手写 SVG。
- 优先复用现有 helper，删除无用代码和未使用的导出；单个 TypeScript 文件不超过 800 行。
- 验证按改动范围执行：改 TypeScript 跑 `npm run typecheck` 和受影响模块的单测；改交互跑对应专项 E2E；改样式跑设计规范检查和 `npm run test:ui`，逐条确认可见差异。不默认跑全量测试，不修改测试来放行规范违规。

## 开发与构建

需要 Node.js 22.19+、Rust stable，以及对应平台的 Tauri 2 系统依赖。

```bash
npm install
npm run typecheck
npm run build
npm run tauri dev
```

桌面开发启动会自动选择空闲的本地端口，并同步给 Tauri 窗口；已有预览服务占用 1420 端口时无需关闭它。退出桌面开发命令时，其前端服务也会关闭。

构建 macOS `.app`：

```bash
CI=true npm run tauri build -- --bundles app
```

构建结果位于 `src-tauri/target/release/bundle/macos/`。

在 Windows 上构建 NSIS `.exe`：

```powershell
npm run tauri build -- --bundles nsis
```

构建结果位于 `src-tauri/target/release/bundle/nsis/`。推送 `v*` 标签会由 GitHub Actions 同时构建并上传 macOS `.dmg` 与 Windows `.exe` 到 GitHub Release。

## 兼容性

当前保证兼容项目测试样本所属的百度 iOS/Android 皮肤格式家族，并已用真实搜狗皮肤及手心皮肤样本覆盖打开、编辑、转换和往返流程。同格式编辑时，未知文件和字段会被保留；跨格式转换以已建模字段为准。其他历史格式仍需真实样本验证。搜狗、手心与百度之间的转换已完成预览和像素验证，但尚未在所有输入法真机上安装验证；复杂动画与平台特有资源可能降级，导出前会提示。详情见皮肤格式规范。

界面支持跟随系统、浅色和深色模式，并使用轻量毛玻璃；Windows 使用系统 Mica 窗口材质。macOS 发布包使用 ad-hoc 签名，尚未使用 Apple Developer ID 公证；首次打开若被 Gatekeeper 拦截，请在 Finder 中右键应用并选择“打开”。Windows 版本依赖系统 WebView2 Runtime。

## 隐私

除 AI 设计外，编辑器在本地处理皮肤文件，不上传皮肤、配置或图片。使用 AI 设计时，模型读取的已授权配置文本、当前画布预览图，以及用户附加的图片或文本会发送到用户在设置中配置的模型服务；使用生图模型时，画面描述会发送到对应的生图服务（部分服务商会同时收到参考图）。图片改色在本地完成。API 密钥以权限受限的 JSON 文件保存在本机应用配置目录中，请只使用可信的模型服务与 API 地址。

## 技术交流与反馈

QQ群：228040912

## 捐赠&鸣谢
如果这个开源项目对你有所帮助，欢迎通过捐赠支持项目的持续开发与维护！

<img width="200" height="200" alt="9c150bcf40915689d373613775945a18" src="https://github.com/user-attachments/assets/b65464e8-61cf-4f33-83df-5661ae7e5838" />

捐赠后，请联系群主并提供你的昵称，我们将在项目的 GitHub README 中公开鸣谢，感谢每一位支持者的认可与鼓励！
你的每一份支持，都是项目持续更新与完善的动力！

感谢以下朋友对本项目的帮助与支持：

@我是MAX、@ིᖭ༏ᖫྀ、@新一、@有酱、@火石灰、@匈奴人永不低头、@Aria、@昵称、@折子戏、@寻花问劉、@牧云

特别感谢 @我是MAX 提供手心输入法适配的技术支持与赞助。

## License

[GNU AGPLv3](LICENSE)。修改本项目并通过网络提供服务（包括部署网页版）时，须向用户公开修改后的完整源码。

`src/palm/` 中由 @yrgba（@我是MAX） 贡献的手心输入法 sxi 导出代码按 GNU GPLv3 授权，与本项目组合使用时适用 AGPLv3 第 13 条。
