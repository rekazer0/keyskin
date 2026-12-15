export interface McpToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const WRITE_TOOLS = new Set([
  "create_project",
  "import_skin",
  "set_ini_value",
  "set_ini_values",
  "remove_ini_value",
  "add_ini_section",
  "remove_ini_sections",
  "create_project_file",
  "set_json_value",
  "set_json_values",
  "replace_project_text",
  "recolor_image",
  "recolor_images",
  "paint_image",
  "create_image",
  "create_sound",
  "update_skin_preview",
  "generate_image",
])

const SCOPE_PROP = {
  type: "string",
  enum: ["panel", "project"],
  description: "可选操作范围：panel（当前面板及引用样式）或 project（整个皮肤项目），留空使用服务默认配置",
}

const SLICE_PROP = {
  type: "integer",
  minimum: 0,
  description: "可选切片序号（.til 中的 IMGn）；省略表示整张图",
}

const IMAGE_FILE_PATH_PROP = {
  type: "string",
  minLength: 1,
  description: "键设所在电脑上的本地图片绝对路径（支持 PNG/JPG/WebP/GIF/BMP，最大 32 MB）；与 pngBase64 二选一，优先推荐以节省上下文",
}

export function mcpTools(allowWrite: boolean, hasImageModel = false): McpToolDef[] {
  const readTools: McpToolDef[] = [
    {
      name: "list_project_templates",
      description: "列出键设首页可用的内置模板、templateId、名称、格式和默认选项，同时返回当前连接的键设应用实例信息。无需打开皮肤。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_skin_context",
      description: "获取当前连接的键设应用实例信息，以及当前打开皮肤的名称、作者、格式、当前外观/方向/布局、选中按键与授权文件/图片摘要。",
      inputSchema: { type: "object", properties: { scope: SCOPE_PROP } },
    },
    {
      name: "get_skin_skill",
      description: "获取指定皮肤格式（或当前打开皮肤格式）的完整结构与样式编辑规范（BDI/BDS/BDA/SSF/SXI）。编辑前建议先调用。",
      inputSchema: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["bdi", "bds", "bda", "ssf", "sxi"], description: "可选皮肤格式；省略则使用当前打开的皮肤格式" },
        },
      },
    },
    {
      name: "get_skin_preview",
      description: "等待画布完成渲染并截取当前键盘画布的实时预览图，便于检查视觉效果、对比度、跨键层级与各状态排版。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "switch_view",
      description: "切换键设当前预览的外观（light/dark）、方向（port/land）、键盘布局（如 py_9.ini、en_26.ini）或皮肤输入状态（0 默认、34 空格无语音、36 空格带语音、21 搜索等），并等待画布重绘完成。",
      inputSchema: {
        type: "object",
        properties: {
          theme: { type: "string", enum: ["light", "dark"], description: "浅色或深色外观" },
          orientation: { type: "string", enum: ["port", "land"], description: "竖屏或横屏方向" },
          layout: { type: "string", description: "目标布局文件名或名称（可先从 get_skin_context 的 availableLayouts 查看）" },
          state: { type: "integer", minimum: 0, maximum: 122, description: "可选皮肤输入状态编号（0 恢复默认态；例如 34 空格无语音、36 空格带语音、21 搜索、23 发送、27 完成）" },
        },
      },
    },
    {
      name: "list_project_files",
      description: "列出当前授权范围内的可编辑配置文件（INI/CSS/JSON）和 PNG 图片资源及切片数量。",
      inputSchema: {
        type: "object",
        properties: {
          scope: SCOPE_PROP,
          prefix: { type: "string", description: "可选路径前缀筛选" },
        },
      },
    },
    {
      name: "list_ini_sections",
      description: "列出指定 INI/CSS 配置文件中的所有配置节名称（可按前缀如 STYLE / KEY 筛选）。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "已授权的 INI/CSS 路径" },
          prefix: { type: "string", description: "可选节名前缀筛选，例如 STYLE 或 KEY" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "read_project_file",
      description: "分页读取已授权配置文件（单次最多 16000 字符）；大样式表优先使用 list_ini_sections + read_ini_sections 或 read_json_paths。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "已授权的项目相对路径" },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 16_000 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "read_ini_sections",
      description: "按名称读取 INI/CSS 配置文件中的若干配置节键值（单次最多 40 节）。",
      inputSchema: {
        type: "object",
        required: ["path", "sections"],
        properties: {
          path: { type: "string", description: "已授权的 INI/CSS 路径" },
          sections: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 40 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "list_json_keys",
      description: "列出 JSON 文件根节点或指定 / 分隔路径下的键名或数组长度，适合快速探索 BDA/SXI 大型 JSON 配置。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "已授权的 JSON 路径" },
          pointer: { type: "string", description: "可选 / 分隔路径；空字符串或省略表示根节点" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "read_json_paths",
      description: "按 / 分隔的路径读取 JSON 配置中的若干值（如 ss_1/118、keys/0）。",
      inputSchema: {
        type: "object",
        required: ["path", "paths"],
        properties: {
          path: { type: "string", description: "已授权的 JSON 路径" },
          paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 40 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "view_image",
      description: "查看已授权的 PNG 图片或其中一个切片，返回尺寸、切片列表、平均色及 PNG 缩略图。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "已授权的 PNG 路径" },
          slice: SLICE_PROP,
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "preview_animation",
      description: "解析并验证 anim.ini 中的指定动画节（返回时长、轨道与诊断提示），并在桌面画布上触发对应动画播放。",
      inputSchema: {
        type: "object",
        required: ["path", "section"],
        properties: {
          path: { type: "string", description: "anim.ini 路径，例如 light/skin/res/anim.ini" },
          section: { type: "string", description: "动画节名称，例如 ANIM1" },
          styleId: { type: "string", description: "可选：绑定了该动画的 STYLE 编号，传入后将在当前画布上触发播放" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "validate_skin",
      description: "对当前皮肤执行真机兼容性与结构预检（检查 Info.txt 单行 127 字节上限、.til 切片尺寸与 INNER_RECT 绝对坐标、pop_menu_icons 工具栏图集与 logo.ini VERSION=1、default.css STYLE_NUM 与 [GLOBAL] 位置、gen.ini OFFSET_NUM、anim.ini 计数、STAT_STYLE/TIP 遮蔽与跨键前景层级遮挡等）。建议每次完成整套修改后在 scope=project 下调用。",
      inputSchema: {
        type: "object",
        properties: { scope: SCOPE_PROP },
      },
    },
  ]

  if (!allowWrite) return readTools

  const writeTools: McpToolDef[] = [
    {
      name: "create_project",
      description: "按用户选择的内置模板新建皮肤并在桌面编辑器中打开。已有项目时需在键设中确认切换。返回新项目的上下文。",
      inputSchema: {
        type: "object",
        required: ["templateId"],
        additionalProperties: false,
        properties: {
          templateId: { type: "string", minLength: 1, description: "list_project_templates 返回的模板 ID" },
          name: { type: "string", minLength: 1, description: "可选项目文件名，不含路径和扩展名；仅作本地项目名，不改动包内皮肤名称、作者与简介（需通过 Info.txt / phoneTheme.ini / skin.json/info 单独更新）" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "import_skin",
      description: "将已有皮肤作为独立的新项目导入桌面编辑器，保留原文件。传 path，或同时传 fileName 和 skinBase64，不传则打开系统文件选择器。已有项目时需在键设中确认切换。返回新项目的上下文。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string", minLength: 1, description: "键设所在电脑上的皮肤文件绝对路径" },
          fileName: { type: "string", minLength: 1, description: "上传文件名，含 .bdi/.bds/.bda/.ssf/.mssf/.sxi/.it/.itx 扩展名" },
          skinBase64: { type: "string", minLength: 1, description: "完整皮肤包 Base64，可含 data: 前缀。HTTP 请求上限 16 MiB，大文件请使用 path。" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "set_ini_value",
      description: "在已有 INI/CSS 配置节中新增或修改单个键值；修改多处请优先使用 set_ini_values。",
      inputSchema: {
        type: "object",
        required: ["path", "section", "key", "value"],
        properties: {
          path: { type: "string" },
          section: { type: "string", description: "已有配置节名称；全局区使用空字符串" },
          key: { type: "string" },
          value: { type: "string" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "set_ini_values",
      description: "在同一 INI/CSS 文件内一次批量新增或修改多个键值（最多 500 项），提交为单步可撤销记录。",
      inputSchema: {
        type: "object",
        required: ["path", "changes"],
        properties: {
          path: { type: "string" },
          changes: {
            type: "array",
            minItems: 1,
            maxItems: 500,
            items: {
              type: "object",
              required: ["section", "key", "value"],
              properties: {
                section: { type: "string" },
                key: { type: "string" },
                value: { type: "string" },
              },
            },
          },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "remove_ini_value",
      description: "删除已有 INI/CSS 配置节中的某个键。",
      inputSchema: {
        type: "object",
        required: ["path", "section", "key"],
        properties: {
          path: { type: "string" },
          section: { type: "string" },
          key: { type: "string" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "add_ini_section",
      description: "在 INI/CSS 末尾新增配置节（如 KEYn 或 STYLEn），自动维护 KEY_NUM / STYLE_NUM。",
      inputSchema: {
        type: "object",
        required: ["path", "section", "entries"],
        properties: {
          path: { type: "string" },
          section: { type: "string" },
          entries: {
            type: "array",
            maxItems: 80,
            items: {
              type: "object",
              required: ["key", "value"],
              properties: { key: { type: "string" }, value: { type: "string" } },
            },
          },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "remove_ini_sections",
      description: "删除 INI/CSS 中的已有配置节，自动重排 KEY 编号并同步 KEY_NUM。",
      inputSchema: {
        type: "object",
        required: ["path", "sections"],
        properties: {
          path: { type: "string" },
          sections: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 80 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "create_project_file",
      description: "在皮肤资源目录或横竖屏目录中新建 .ini 或 .til 文件（如 light/skin/res/anim.ini、light/skin/res/logo/pop_menu_icons.til、light/skin/port/logo.ini）。新建 .til 时会校验 SOURCE_RECT、INNER_RECT 绝对坐标及 TILE_NUM。",
      inputSchema: {
        type: "object",
        required: ["path", "text"],
        properties: {
          path: { type: "string", description: "相对路径，例如 light/skin/res/anim.ini、light/skin/port/logo.ini 或 light/skin/res/logo/pop_menu_icons.til" },
          text: { type: "string", maxLength: 60_000, description: "初始 INI/TIL 文本内容" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "set_json_value",
      description: "修改 JSON 配置中单个路径的值，或为已有对象添加成员。",
      inputSchema: {
        type: "object",
        required: ["path", "pointer", "valueJson"],
        properties: {
          path: { type: "string" },
          pointer: { type: "string", minLength: 1 },
          valueJson: { type: "string", maxLength: 50_000 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "set_json_values",
      description: "在同一 JSON 配置中一次批量写入多个路径的值（最多 500 项）。",
      inputSchema: {
        type: "object",
        required: ["path", "changes"],
        properties: {
          path: { type: "string" },
          changes: {
            type: "array",
            minItems: 1,
            maxItems: 500,
            items: {
              type: "object",
              required: ["pointer", "valueJson"],
              properties: {
                pointer: { type: "string", minLength: 1 },
                valueJson: { type: "string", maxLength: 50_000 },
              },
            },
          },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "replace_project_text",
      description: "对已授权 JSON 配置做精确小片段替换，替换后必须是有效 JSON。",
      inputSchema: {
        type: "object",
        required: ["path", "oldText", "newText", "expectedOccurrences"],
        properties: {
          path: { type: "string" },
          oldText: { type: "string", minLength: 1, maxLength: 50_000 },
          newText: { type: "string", maxLength: 50_000 },
          expectedOccurrences: { type: "integer", minimum: 1, maximum: 20 },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "recolor_image",
      description: "将已授权 PNG 整图或指定切片重新着色为目标 RRGGBB 颜色，保留明暗层次与透明度。",
      inputSchema: {
        type: "object",
        required: ["path", "color"],
        properties: {
          path: { type: "string" },
          slice: SLICE_PROP,
          color: { type: "string", description: "目标颜色 RRGGBB 或 AARRGGBB" },
          preserveNeutral: { type: "boolean", description: "默认 true 保留灰白黑像素；改纯灰/黑/白底图请设 false" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "recolor_images",
      description: "对同一 PNG 的多个切片批量改色（最多 64 项）。",
      inputSchema: {
        type: "object",
        required: ["path", "entries"],
        properties: {
          path: { type: "string" },
          entries: {
            type: "array",
            minItems: 1,
            maxItems: 64,
            items: {
              type: "object",
              required: ["color"],
              properties: {
                slice: SLICE_PROP,
                color: { type: "string" },
                preserveNeutral: { type: "boolean" },
              },
            },
          },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "paint_image",
      description: "将自定义图片绘制到指定图片或切片区域（支持本地绝对路径 filePath 或 pngBase64 二选一）；默认按原切片透明轮廓裁剪（keepShape=true）以保持圆角按键形状。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string" },
          slice: SLICE_PROP,
          filePath: IMAGE_FILE_PATH_PROP,
          pngBase64: { type: "string", description: "图片 Base64 数据（可不含 data: 前缀）；与 filePath 二选一" },
          keepShape: { type: "boolean", description: "默认 true：按原图透明通道裁剪；重绘不透明背景板时可设 false" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "create_image",
      description: "在皮肤资源目录中新建 PNG 图片资源（支持本地绝对路径 filePath 或 pngBase64 二选一，非 PNG 格式会自动转码为 PNG；例如粒子贴图 light/skin/res/dew_particle.png 或工具栏图标图集 light/skin/res/logo/pop_menu_icons.png）。若为工具栏图集，须配套 pop_menu_icons.til（TILE_NUM > 最大 IMG 编号）、gen.ini [LOGO] 与 logo.ini（VERSION=1）。",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "相对路径，例如 light/skin/res/dew_particle.png" },
          filePath: IMAGE_FILE_PATH_PROP,
          pngBase64: { type: "string", description: "图片 Base64（可不含 data: 前缀）；与 filePath 二选一" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "create_sound",
      description: "在皮肤资源目录中新建按键音效文件（支持 WAV / OGG / MP3 / AIFF，Base64 编码），随后可在 default.css 中用 PRESS_SOUND_PATH 绑定。",
      inputSchema: {
        type: "object",
        required: ["path", "audioBase64"],
        properties: {
          path: { type: "string", description: "相对路径，例如 light/skin/res/celadon_tap.wav" },
          audioBase64: { type: "string", description: "音频文件的 Base64 数据（可不含 data: 前缀）" },
          scope: SCOPE_PROP,
        },
      },
    },
    {
      name: "update_skin_preview",
      description: "更新皮肤包的效果预览图（如 demo.png / preview.png / square_preview.png）。传入 filePath 或 pngBase64 时写入自定义预览图，均省略时直接截取当前键盘画布保存为效果预览图。",
      inputSchema: {
        type: "object",
        properties: {
          filePath: { type: "string", minLength: 1, description: "可选：键设所在电脑上的本地预览图绝对路径（支持 PNG/JPG/WebP/GIF/BMP，最大 32 MB）；与 pngBase64 二选一" },
          pngBase64: { type: "string", description: "可选：自定义预览图 Base64；与 filePath 二选一，均留空则自动截取当前画布" },
          path: { type: "string", description: "可选目标路径（默认按格式使用 demo.png / preview.png / square_preview.png）" },
          scope: SCOPE_PROP,
        },
      },
    },
  ]

  if (hasImageModel) {
    writeTools.push({
      name: "generate_image",
      description: "调用键设「设置 > AI 模型 > 生图模型」中配置的生图模型绘制图片。传入 path 时直接写入皮肤中的已有图片/切片或新建 PNG 资源；省略 path 时直接返回生成的图片而不修改皮肤。",
      inputSchema: {
        type: "object",
        required: ["prompt"],
        properties: {
          prompt: { type: "string", minLength: 1, maxLength: 2_000, description: "图片生成提示词" },
          path: { type: "string", description: "可选目标 PNG 路径：已有图片则重绘整图或指定切片；不存在则新建 PNG 资源；省略则仅生成并返回图片" },
          slice: SLICE_PROP,
          keepShape: { type: "boolean", description: "重绘已有图片/切片时是否保留原透明轮廓（默认 true）" },
          useReference: { type: "boolean", description: "重绘已有图片/切片时是否将当前图片作为参考图传给生图模型（默认 true）" },
          referenceFilePath: { type: "string", minLength: 1, description: "可选自定义参考图本地绝对路径（支持 PNG/JPG/WebP/GIF/BMP，最大 32 MB）；与 referencePngBase64 二选一，仅支持参考图的生图模型会使用" },
          referencePngBase64: { type: "string", description: "可选自定义参考图 Base64（可不含 data: 前缀）；与 referenceFilePath 二选一，仅支持参考图的生图模型会使用" },
          scope: SCOPE_PROP,
        },
      },
    })
  }

  return [...readTools, ...writeTools]
}
