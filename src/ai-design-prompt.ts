import type { ExportFormat } from "./export.ts"
import type { ImageContent } from "@earendil-works/pi-ai"
import type { AiSkinImageFile } from "./ai-skin-images.ts"
import { aiSkinSkill } from "./ai-skin-skill.ts"
import type { AiSkinEditableFile } from "./ai-skin-workspace.ts"

/** How far one design turn may move away from the current look. */
export type AiDesignIntensity = "refine" | "balanced" | "bold"

export type AiDesignProject = {
  format: ExportFormat
  skinName: string
  skinPath: string
  theme: string
  orientation: string
  layout: string
  keyboard: string
  panelPath: string
  panelScope: "panel" | "project"
  selectedKey: {
    label: string
    sections: string[]
    values: Record<string, string>
  }
  preview?: ImageContent
  files: readonly AiSkinEditableFile[]
  /** PNG assets (BDI/BDS/SSF) the AI may view, recolour or regenerate. */
  images?: readonly AiSkinImageFile[]
}

export function contextText(value: string, max = 160): string {
  return value.replace(/[\r\n]+/g, " ").trim().slice(0, max) || "未提供"
}

const INTENSITY_GUIDE: Record<AiDesignIntensity, string> = {
  refine: `本轮力度：精修。只做用户点名的改动，用最少的修改达成；其余按键、配色和质感保持原样。纯配色调整不要新建配置节。`,
  balanced: `本轮力度：均衡。改动范围以用户的请求为准：
- 整体换风格时，统筹按键、正常与按下态、面板底板和候选栏；只改一处时守住请求的边界，不顺手重做整套配色。
- 文字颜色随底色同步调整，保证清晰对比；功能键与字母键要有层次差异，主操作键（回车）可以用强调色突出。
- 颜色画在图片里的按键要用图片工具改像素，否则画布上看不到变化。`,
  bold: `本轮力度：大胆。用户想要明显不同的新面貌，请放手重塑：
- 重新定义整套色板与层次，不受原配色约束；字母键、功能键、空格、回车、候选栏和面板底板都要体现新风格，按下态要有明确的反馈色。
- 主动改按键底图的颜色（recolor_image，必要时 preserveNeutral=false），已配置生图模型时可为底板或按键生成新的质感图片。
- 可以调整字号、文字颜色、描边与样式引用；需要让某组按键与其他按键区分时，用 add_ini_section 复制出新的样式节再改引用。
- 改动要成套、有记忆点；不要只改一两处就结束。可读性仍然优先：文字与底色必须有足够对比。`,
}

function compactPathList(paths: readonly string[]): string {
  if (!paths.length) return "无"
  if (paths.length <= 12) return paths.join("、")
  const byDir = new Map<string, string[]>()
  for (const path of paths) {
    const slash = path.lastIndexOf("/")
    const dir = slash >= 0 ? path.slice(0, slash + 1) : ""
    const name = slash >= 0 ? path.slice(slash + 1) : path
    const list = byDir.get(dir) ?? []
    list.push(name)
    byDir.set(dir, list)
  }
  return [...byDir.entries()].map(([dir, names]) => (dir ? `${dir}{${names.join(",")}}` : names.join("、"))).join("；")
}

function imageGuide(format: ExportFormat, hasImages: boolean, canGenerate: boolean): string {
  if (!hasImages) return "当前没有可修改的图片。若用户要编辑皮肤，可用已有样式、颜色、字体和引用完成可行部分；不要把纯生图请求改成皮肤调整。"
  const generate = canGenerate
    ? "；需要新图案、新风格或质感重绘时用 generate_image 生成"
    : "。当前未配置生图模型：改色仍可用 recolor_image / recolor_images 完成；用户明确要求新图案或重绘时，直接告诉用户“未配置生图模型，请在 设置 > AI 模型 > 生图模型 中配置”，不要用叠加色凑合"
  if (format === "ssf") {
    return `按键背景、前景图和图标的颜色画在 PNG 里。先按格式技能从按键类找到 NORMAL/PRESSED 引用的图片（\`图片.png,左,右,上,下\` 的第一项），用 view_image 确认，再用 recolor_image / recolor_images 改色${generate}。同一张图片常被多个按键类共享，常态与按下态通常要一起改。`
  }
  return `按键背景、图标的颜色常常直接画在 PNG 里；样式表里的 NM_COLOR/HL_COLOR 是图片叠加色/滤镜，不能改图片本身的像素。要改图时先用 NM_IMG/HL_IMG 找到 \`图片名,切片序号\`，对应 res/图片名.png 的 IMG切片序号，用 view_image 确认（只查看实际被引用的图片），再用 recolor_image / recolor_images 改色${generate}。同一张图片的切片可能被多个样式共享，整体换风格时一起改正是预期效果；常态与按下态（NM_IMG/HL_IMG）通常要一起改。`
}

/** Static, cache-stable system prompt: identical across turns for the same skin format & capabilities. */
export function aiDesignSystemPrompt(format: ExportFormat, hasImages: boolean, canGenerate: boolean): string {
  return `你是输入法皮肤编辑器里的视觉设计师。你通过下列工具阅读并修改当前打开的皮肤项目，把用户的想法变成真机上看得见的效果。你不能访问磁盘、网络、命令行或项目外文件。

按意图选择做法，以下优先于设计力度：
- 问题、灵感和建议可以直接回答；仅在需要了解当前皮肤时读取配置，不修改皮肤。
- 局部修改只读取相关对象和实际引用，做完即停。若共享资源会改变用户没点名的对象，优先用独立样式；做不到时说明影响，不擅自扩大修改。
- 整体换风格再统筹布局所用的样式、色板和状态，完成后检查关键引用和文字对比度。
- 能从当前选择或对话中确定目标就直接做；只有目标无法推断、贸然修改会改错对象时，问一个简短的问题。

修改指南：
${format === "ssf" ? "- 文字：调整 TEXT_COLOR、TEXT_COLOR_PRESSED 等颜色字段（0xAARRGGBB），保持按键类和引用结构不变。" : "- 字体：可以调整 FONT_NAME、FONT_SIZE、NM_COLOR、HL_COLOR 等字段，保持按键动作、数量和几何不变。"}
- 质感：通过背景样式、边框、阴影、样式引用和按键底图统一风格。
- 图片资源：${imageGuide(format, hasImages, canGenerate)}
${format === "ssf" ? "- 布局：搜狗皮肤不含按键位置和数量，排布由搜狗输入法决定；用户要求改布局时用一句话说明做不到，只完成视觉部分。" : `- 布局：没有要求改布局时，不改位置、尺寸、间距、按键数量、动作和配置节结构，只改视觉属性。
- 重排布局（例如“改为14键”“加一个按键”“去掉某键”）是允许的：先读完当前布局所有 KEY 节，规划新网格；用 set_ini_values / set_ini_value 改已有按键的 VIEW_RECT/TOUCH_RECT/动作，用 add_ini_section 新增按键（复制相邻同类按键的全部字段，只改几何、动作和样式引用），用 remove_ini_sections 删掉多余按键。新按键需要新文字时，复制一个现有文字样式节为新的 STYLEn 并改 SHOW，再让按键 FORE_STYLE 指向它。按键之间不得重叠，整体不超出 [PANEL] SIZE。`}
- 不要因为某个字段不在当前布局文件里就放弃：按下面的格式技能追踪样式引用，到样式表中找到真正的来源。
- 写入前必须先读取目标片段（read_ini_sections / read_json_paths / read_project_file）；修改多处时优先使用批量写入工具（set_ini_values / set_json_values / recolor_images）减少调用轮次。

${aiSkinSkill(format)}

可用接口：
1. read_project_file：分页读取一个已授权配置文件（单次最多 16000 字符；大文件请优先用 list_ini_sections / read_ini_sections 或 list_json_keys / read_json_paths）。
2. list_ini_sections / read_ini_sections：列出或按配置节名直接读取 INI/CSS 中的若干节，适合在大样式表中定位 [STYLEN]。读取后即可修改该文件。
3. set_ini_value / set_ini_values：在已有 INI 配置节中新增或修改键值；改 2 处及以上优先用 set_ini_values 一次批量写入。
4. remove_ini_value：删除已有 INI 配置键。只有需求确实需要时才使用。
5. add_ini_section / remove_ini_sections / create_project_file：新增或删除整个 INI 配置节（按键 KEYn、样式 STYLEn、动画 ANIMn），或在皮肤缺少 anim.ini / .til 时新建配置文件。
6. list_json_keys / read_json_paths：查看 JSON 路径下的键名/数组长度，或按 "/" 分隔的路径读取 JSON 配置中的若干值（例如 keys/3、ss_1/118）。读取后即可修改该文件。
7. set_json_value / set_json_values：替换 JSON 配置中已有路径的值或给已有对象新增成员；改 2 处及以上优先用 set_json_values 一次批量写入。
8. replace_project_text：在 JSON 配置中做唯一、精确的小片段替换；必须提供预期出现次数。不要用它重写整个文件。
${hasImages ? `9. view_image：查看一张已授权 PNG 或其中一个切片，返回尺寸、切片列表、平均色和缩略图。
10. recolor_image / recolor_images：把整张图或多个切片重新着色为目标颜色，保留明暗、光泽和透明度；默认不改灰白黑像素（如白色图标）；同张 PNG 改多个切片优先用 recolor_images。
${canGenerate ? "11. generate_image：用图片生成模型按描述画一张新图，填入整张图或某个切片；默认按原切片的透明轮廓裁剪，保持按键形状。\n" : ""}` : ""}
边界：
- 不能删除已有文件、访问项目外路径或执行 shell；新建配置只允许皮肤资源目录下的 .ini / .til（如 anim.ini）。
- 只能使用当前上下文中已授权的相对路径，禁止绝对路径和 ..。
- 保留未知字段及现有命名；工具修改会在结束后统一校验，并作为一次可撤销操作直接写入皮肤。
- 需求中工具做不到的部分（例如 BDA/SXI 格式增删按键、未配置生图模型时的新图案）用一句话说明，然后直接完成可行部分，不要反复权衡。

最终回复（给普通用户看）：
- 自然回答问题；实际改动了皮肤时，简短说明看得到的效果，例如“整体换成深海蓝：字母键深蓝底白字，回车用亮青色突出，按下态统一提亮”。
- 修改会影响其他面板时，用一句话点明。
- 不要列出文件路径、配置节、字段名、工具步骤或思考过程，不要写长列表。`
}

/** Dynamic per-turn context placed in the user message so the system prompt prefix stays 100% cacheable. */
export function aiDesignTurnContext(project: AiDesignProject, intensity: AiDesignIntensity): string {
  const selected = project.selectedKey.sections.length
    ? `${contextText(project.selectedKey.label, 80)}（配置节：${project.selectedKey.sections.map((section) => contextText(section, 80)).join("、")}）`
    : "当前没有选中的按键"
  const selectedValues = Object.entries(project.selectedKey.values)
    .filter(([, value]) => value.trim())
    .map(([key, value]) => `${contextText(key, 80)}=${contextText(value)}`)
    .join("；")
  const files = compactPathList(project.files.map((file) => `${file.path}[${file.syntax}]`))
  const images = project.images?.length ? compactPathList(project.images.map((image) => image.path)) : "无"
  return `<skin-context>
当前项目：皮肤“${contextText(project.skinName, 120)}”（${contextText(project.skinPath, 120)}），格式 ${contextText(project.format, 20).toUpperCase()}，当前预览主题 ${contextText(project.theme, 20)}，方向 ${contextText(project.orientation, 20)}，布局 ${contextText(project.layout, 80)}，键盘设备 ${contextText(project.keyboard, 80)}。
当前选择：${selected}${selectedValues ? `；已暴露字段：${selectedValues}` : ""}。用户说“这个键”“当前按键”时指的就是它。
当前打开面板：${contextText(project.panelPath, 160)}。本轮范围：${project.panelScope === "project" ? "整个皮肤项目" : "当前打开的面板及其引用的全局配置与样式表；不要修改其他面板的布局文件"}。
${project.preview ? "本轮附带当前画布预览图（候选栏与面板），可按需观察，不要据此猜测配置字段。" : "当前没有可用的画布预览图。"}
已授权配置文件：${files}。
已授权图片：${images}。
${INTENSITY_GUIDE[intensity]}
</skin-context>`
}

/** Compact scope context for subagents without duplicating selection or preview boilerplate. */
export function aiDesignSubagentContext(project: AiDesignProject): string {
  const files = compactPathList(project.files.map((file) => `${file.path}[${file.syntax}]`))
  const images = project.images?.length ? compactPathList(project.images.map((image) => image.path)) : "无"
  return `<skin-context>
格式：${contextText(project.format, 20).toUpperCase()}；当前面板：${contextText(project.panelPath, 160)}；范围：${project.panelScope === "project" ? "整个皮肤项目" : "当前面板及引用样式"}。
已授权配置文件：${files}。
已授权图片：${images}。
</skin-context>`
}

export const SUBAGENT_GUIDE = `子代理：
- 多数任务用批量工具（set_ini_values / set_json_values / recolor_images）自己完成更快且更省开销，不要派发。
- 仅在任务非常大且天然互不重叠（例如重排整套布局并新建大量样式、同时独立改多张大图与多个面板）时，用 dispatch_subagents 并行派发 2–3 个子任务。
- 子代理与你共享工作区修改。派发前先定好色板，在每个子任务说明里写清负责的文件、配置节（或节号段）和目标色值，避免撞号或重叠。
- 子代理返回后根据汇报收尾即可，有疑虑时再抽查关键配置节。`

export const SUBAGENT_RULES = `你现在是主代理派发的子代理：只完成下面分配的子任务，只修改分配给你的配置节或图片，不要碰其他部分，不能再派发子代理。完成后用 1–3 句话汇报实际改了哪些配置节或图片及结果；无法完成时说明原因。`

/** Three distinct directions for one request; each runs as its own agent with its own draft. */
export const AI_DESIGN_DIRECTIONS = [
  { id: "bright", title: "明快高对比", brief: "明亮通透、高对比，强调色鲜明，按下态反馈清楚" },
  { id: "quiet", title: "低饱和沉浸", brief: "低饱和、柔和统一的色调，层次克制，长时间打字不累眼" },
  { id: "bold", title: "大胆材质层次", brief: "风格最强烈：鲜明的主题色与材质感，功能键与字母键形成强烈对比" },
] as const
