import type { ExportFormat } from "./export.ts"
// 注入 AI 设计系统提示的皮肤格式知识；规则须与 atlas.ts / keyboard.ts 的实际解析保持一致。
const INI_SKILL = `## 皮肤格式技能（BDI/BDS）

### 文件分工
- \`<主题>/skin/<port|land>/*.ini\`：面板布局（如 py_9.ini、en_26.ini）。每个按键是一个配置节（KEY1、KEY2…），只描述几何（VIEW_RECT/TOUCH_RECT）、动作（CENTER/UP/DOWN/LEFT/RIGHT/HOLD）、样式引用（BACK_STYLE/FORE_STYLE）和 SHOW 序号。布局里的“文字”通常不在这里。
- \`<主题>/skin/<port|land>/gen.ini\`：全局面板配置，[PANEL] 的 SIZE、BACK_STYLE 是键盘整体尺寸和底板样式，OFFSET_NUM 须 ≥ 最大 \`[OFFSETn]\` 编号；[CAND]/[INPUT] 是候选栏和输入码区域。
- \`<主题>/skin/<port|land>/res/default.css\`，不存在时用 \`<主题>/skin/res/default.css\`：样式表。扩展名是 .css，但语法是 INI，用 set_ini_value 修改。按键上看到的文字、字体、字号、颜色、背景图引用全部定义在这里。布局里的 SHOW 是传给内核的键值/样式引用，不是显示文字。
- **状态切换（STAT_STYLE → TIPn，极易踩坑）**：百度安卓按 \`STAT_STYLE\` 书写顺序取**第一个成立状态**对应的 \`[TIPn]\`，用其中声明的 \`BACK_STYLE\`、\`FORE_STYLE\`、\`POS_TYPE\`、\`FORE_OFFSET\`、\`ANIM_STYLE\` 等覆盖原 \`[KEYn]\`（未写字段继承原键）：
  - **空格键（S34/S36/S37 互斥且必中其一）**：真机必处于长按语音关（\`S34\`）、长按语音开（\`S36\`）或多语言（\`S37\`）之一；只改 \`KEY10\` 的 \`BACK_STYLE\` / \`FORE_STYLE\` / 贴纸而不同步对应 \`TIPn\`，**真机和预览都会完全看不到改动**。
  - **回车键（S17/S21/S23/S27/S4 等）与其他带 STAT_STYLE 的键（如 S67/S68/S69）**：在搜索/发送/完成等输入框下同样会切到对应 \`TIPn\`；修改这些按键的键帽样式、前景或贴纸时，**必须同步更新所有关联的 \`TIPn\`**。
- **面板尺寸与小米底部栏**：\`gen.ini\` 的 \`[PANEL] SIZE\`（如 \`1080,585\`）是标准百度安卓面板区域，底图在普通安卓手机上完整映射到该尺寸。小米模板中位于 \`y ≥ PANEL.SIZE.height\` 的 \`KEY50\`/\`KEY51\` 属于小米全面屏底部优化栏专用键，普通安卓设备不显示；设计背景主视觉时应把核心构图放在 \`PANEL.SIZE\` 区域内。

### 样式引用解析（最重要）
- BACK_STYLE=N：取第一个数字，背景样式是样式表 [STYLEN]。
- FORE_STYLE=A,B,…：每个数字 N 依次查 [STYLEN]，再查 [STYLE⌊N/100⌋] 作为字体与颜色的回退（BEE/实测惯例，手册未明文）。例：FORE_STYLE=72,192 → [STYLE72]、[STYLE192]、[STYLE1]。字体、字号、颜色取第一个提供该字段的节。
- 样式节字段：
  - SHOW：该样式绘制的文字（例如“ABC”“分词”“重输”）。改按键显示文字 = 改对应 [STYLEN] 的 SHOW，绝不能改布局里的动作字段。
  - NM_COLOR / HL_COLOR：常态 / 按下颜色。有图片时是图片叠加色，有文字时是文字颜色。格式 RRGGBB 或 AARRGGBB（alpha 在前，00 为全透明）。
  - NM_IMG / HL_IMG：\`图片名,切片序号\`，指向 res/图片名.png 与 res/图片名.til 中的 [IMG序号] 切片。引用只能改成已存在的图片名和切片；按键颜色、图案若画在图片里，用 view_image / recolor_image / generate_image 直接修改该切片的像素。
  - FONT_NAME（字体名称，也可以是系统字体名，如 .SFUIDisplay-Medium）、FONT_SIZE、FONT_CLEARTYPE、BORDER_COLOR。内嵌字体路径用 [GLOBAL] FONT_PATH；STYLE 级 FONT_PATH 仅 iOS 支持（手册第 163 页）。Android 的 CSS 样式不解析 FONT_NAME，且百度安卓按系统字体绘制按键文字，BDS 导出时编辑器会用 GLOBAL 字体把按键文字切成图片（样式里的 BAKED_* 字段是切片前的原文字，不要手改）。
  - FONT_WEIGHT 在客户端不解析，且官方文档里是“字体宽度”而不是字重；不要用它加粗，也不要新增该字段。
  - 候选栏候选字和输入码文字在真机使用用户字体；皮肤只能控制 FONT_SIZE、NM_COLOR/HL_COLOR、FIRST_FORE/FIRST_BACK 和背景样式，不能改它们的字体或字重。
- [GLOBAL]：必须位于 \`default.css\` 首节；\`STYLE_NUM\`（预定义样式总数，须 ≥ 最大 STYLE 编号，否则超出样式在安卓真机不生效）、\`FONT_PATH\`（内嵌字体路径，相对 CSS 所在目录如 \`../../res/font.ttf\`，主要作用于按键前景）。
- 图片文件数上限：百度安卓单主题仅加载前 128 张 PNG，多图标/装饰/粒子优先合并图集（\`.png\` + \`.til\`）。

### 跨键前景与真机绘制层级（BDS/BDI）
- **跨键贴纸/角色做法**：在目标按键的 \`FORE_STYLE\` 追加前景槽位（指向配置了 \`NM_IMG\`/\`HL_IMG\` 且**不写 \`INNER_RECT\`** 的 \`[STYLEn]\`），并通过 \`POS_TYPE\`（指向 \`gen.ini\` 的 \`[OFFSETn]\`，须同步更新 \`OFFSET_NUM\`）或 \`FORE_OFFSET\`（相对按键中心偏移 \`dx,dy\`，按槽位用分号分隔）移到键缝或跨键位置。
- **不裁剪但严格按层级遮挡**：百度安卓（BDS）与 BDI **均不会**把单键前景裁剪在 \`VIEW_RECT\` 内，跨键前景会完整溢出到邻近按键与键缝上。真机从底到顶的绘制顺序为：**面板底图 → \`[LIST]\`（九键左侧符号栏）→ \`KEY1\`、\`KEY2\`… 按 \`KEY\` 编号从小到大依次绘制**（S0 叠层皮肤的状态层在普通键之上）。
- **挂键避坑规则**：跨键前景**必须挂在被跨越按键中 \`KEY\` 编号最大的键上**，否则编号更大的邻近键会在之后绘制并盖住贴纸边缘（例：贴纸跨 \`KEY6\` 与 \`KEY11\`/\`KEY17\` 时应挂在 \`KEY17\`/\`KEY11\` 而非 \`KEY6\`；跨 \`[LIST]\` 与 \`KEY7\` 时挂在 \`KEY7\` 即可盖在 \`[LIST]\` 之上）。
- **贴纸与按键动画解耦**：若不希望跨键贴纸随按键缩放抖动，给该键改用 \`BACK_ANIM_STYLE\` 绑定键帽动画，或用 \`FORE_ANIM_STYLE\` 按槽位控制并将贴纸槽位设为 \`0\`。若贴纸挂在带 \`STAT_STYLE\` 的键（如空格）上，务必同步追加到对应所有 \`TIPn\`。

### 切片与九宫格（.til）
- \`SOURCE_RECT=x,y,w,h\` 必须落在对应 PNG 实际尺寸内且 \`w,h > 0\`；\`[GLOBAL] TILE_NUM\` 须 ≥ 最大 \`IMGn\` 编号。
- **\`INNER_RECT\` 必须是整张 PNG 图集的绝对坐标**，严禁填相对 \`SOURCE_RECT\` 的局部坐标（例：\`[IMG2]\` 的 \`SOURCE_RECT=0,86,128,86\`，局部偏移 \`y=36\` 必须写成 \`INNER_RECT=40,122,48,14\`，否则百度安卓 \`ImginiLoader\` 抛出 \`y must be >= 0\` 导致整张切片失效）。整片缩放时不要写 \`INNER_RECT\`，也不要写与 \`SOURCE_RECT\` 完全相同的零边距九宫格。

### 动画与粒子（anim.ini）
- 配置文件路径：\`<主题>/skin/res/anim.ini\`（若皮肤尚无动画文件，可用 create_project_file 新建，首节写 \`[GLOBAL]\nANIM_NUM=0\`）。
- 新增 \`[ANIMn]\` 节时用 add_ini_section 会自动同步 \`[GLOBAL] ANIM_NUM\`：
  - **基础变换（CATEGORY=0）**：\`TYPE=0\` 透明度（FROM/TO 0–255）、\`TYPE=1\` 旋转（角度）、\`TYPE=2\` 位移（相对百分比或 FROM_PX/TO_PX）、\`TYPE=3\` 缩放（如 \`FROM=100,100\`、\`TO=94,94\`、\`PIVOT=50,50\`）；配合 \`DURATION\`（毫秒）、\`DELAY\`、\`INTPOL\`（0 线性 / 1 加速 / 2 减速 / 3 缓入缓出 / 4 弹跳）、\`REPEAT_CNT\`（1 或 inf）、\`REPEAT_MODE\`（0 重复 / 1 往返）。
  - **组合动画（CATEGORY=1）**：\`BUILD_LIST=1,2\`（逗号分隔子动画编号）、\`BUILD_NUM\`（必须等于 \`BUILD_LIST\` 项数）、\`BUILD_METHOD\`（0 并行 / 1 顺序 / 2 随机）。
  - **粒子发射器（CATEGORY=3）**：\`PARTICLE_IMAGE=<STYLE编号>\`（指向样式表中配置了 NM_IMG 的粒子样式），配合 \`LIFE\`（毫秒区间如 \`350,650\`）、\`TOTAL_NUMBER\`、\`BIRTH_RATE\`、\`VELOCITY\`、\`VELOCITY_DIRECTION\`（角度区间如 \`0,360\`）、\`ACCELERATION\`、\`ACCELERATION_DIRECTION\`（90 为向下重力）、\`INIT_SCALE\`、\`SCALE_SPEED\`、\`INIT_ROTATE\`、\`ROTATE_SPEED\`、\`INIT_ALPHA\`、\`ALPHA_SPEED\`、\`DURATION\`、\`EMIT_REGION=0,0,1,1\`、\`EMIT_TYPE=1\`。
- **绑定到按键或面板**：在 \`default.css\` 新建动画样式 \`[STYLEn]\` 写入 \`PRESS_ANIM=动画编号\`（按下播放）、\`RELEASE_ANIM\`（抬起）、\`SHOW_ANIM\`（面板/按键出现）；然后在布局 ini 的 \`[KEYn]\` 或 \`gen.ini\` 的 \`[PANEL]\` 设置 \`ANIM_STYLE=样式编号\`。

### 音效、工具栏图标与皮肤预览图
- **按键音效**：音频文件放在 \`<主题>/skin/res/*.wav\`（或 \`.ogg\` / \`.mp3\`）；在 \`default.css\` 新建音效样式 \`[STYLEn]\` 写入 \`PRESS_SOUND_PATH=文件名.wav\`；在 \`gen.ini\` 的 \`[PANEL]\` 设置 \`SOUND_STYLE=样式编号\` 作为默认按键音，在特定按键（空格、回车、退格）设置独立的 \`SOUND_STYLE\` 覆盖。
- **Android BDS 工具栏图标（完整激活条件，缺一不可）**：
  1. 资源文件：浅/深主题各放一份 \`<主题>/skin/res/logo/pop_menu_icons.png\` 与 \`pop_menu_icons.til\`。
  2. 功能索引与切片对应：\`IMG25\` 光标、\`IMG26\` 表情、\`IMG27\` 键盘类型、\`IMG29\` 语音输入、\`IMG31\` 搜索、\`IMG50\` 剪贴板、\`IMG67\` 收起键盘。**务必核对每个 \`IMGn\` 的 \`SOURCE_RECT\` 与 PNG 中实际图标位置一一对应**，写完后用 \`view_image(path, slice=n)\` 抽查避免错位。
  3. \`pop_menu_icons.til\`：\`[GLOBAL]\` 必须写 \`USE_ALPHA=1\` 且 \`TILE_NUM\` **严格大于最大 IMG 编号**（含 \`IMG67\` 时写 \`TILE_NUM=68\`，百度 \`LogoIconSource\` 只读取 \`n < TILE_NUM\`）。
  4. \`gen.ini\` 与 \`logo.ini\`：每个主题的 \`port/gen.ini\` 和 \`land/gen.ini\` 均须声明 \`[LOGO]\nLAYOUT_NAME=logo\`，并在同目录创建 \`port/logo.ini\` 与 \`land/logo.ini\`（可用 \`create_project_file\` 创建），内容包含 \`[GLOBAL]\nICON_NUM=1\nVERSION=1\n\n[PANEL]\nBACK_STYLE=<纯色样式ID>\nICON_INDEX=1\n\n[ICON1]\nFORE_STYLE=<候选文字样式ID>\nTEXT_STYLE=<候选文字样式ID>\`。缺少 \`VERSION=1\` 时百度安卓不会加载 \`pop_menu_icons\`。
- **皮肤信息、作者与效果预览图**：
  - 元数据文件为根目录 \`Info.txt\`（全局区 \`""\`，无节名；双主题 BDI 若另含 \`light/skin/Info.txt\`、\`dark/skin/Info.txt\` 须同步保持一致），核心字段包括：\`Name\`（皮肤展示名，不要带 \`.bds\`/\`.bdi\` 后缀）、\`Author\`（作者署名）、\`Description\`（简短皮肤说明）、\`SupportDarkMode\`（\`1\`/\`0\`，须与实际是否含双主题一致）、\`Abilities\`（含按键音效时保留 \`Sound\`）。
  - **作者与署名规则（必守）**：基于内置模板新建或整套原创重设计皮肤时，**必须更新 \`Name\`、\`Author\` 与 \`Description\`**（若用户未指定作者名，先确认或使用用户指定署名，未特别指定可署名 \`KeySkin\`，**严禁遗留内置模板原作者信息**）；二次修改用户导入的已有皮肤时，**默认保留原作者 \`Author\` 与原名称**，仅在用户明确要求时修改。
  - **真机兼容限制**：\`Info.txt\` **每行 UTF-8 严禁超过 127 字节**（否则百度安卓 \`SkinSysIO.readInfo\` 报 \`index=-128\` 并提示「存在兼容问题」无法启用）。
  - \`demo.png\` 是皮肤包的效果预览图，完成整套视觉重设计后用 \`update_skin_preview\` 同步更新。

### 推荐工作流与交付前自检
1. 在布局 ini 中定位目标按键节，读出 BACK_STYLE / FORE_STYLE。
2. 按上面的规则换算出样式节名，用 read_ini_sections 直接读取样式表中的这些节（样式表很大时不要分页通读）。
3. 找到真正提供目标字段（SHOW、颜色、字体…）的那个节再修改；画布上看到的文字或图标要先在样式节里找到来源。
4. 样式节可能被多个按键、多个面板共享（拼音与英文 9 键常共用字母样式）。修改前在当前布局中确认还有哪些按键引用同一节，在总结里说明受影响的按键，并提醒可能影响其他面板；需要只改一处时，可用 add_ini_section 复制出新的 STYLEn 并改该按键的引用。注意横竖屏、浅深色各自 \`default.css\` 的 \`[GLOBAL] STYLE_NUM\` 与 \`gen.ini\` 的 \`[PANEL] OFFSET_NUM\` 均须 ≥ 最大编号。
5. 修改多个键或样式时，优先用 set_ini_values 一次批量写入；确认返回状态无误即可，不要逐节重复复读。调用 \`generate_image\` 时若知名版权角色触发安全审核拒绝，改用无版权风险的通用视觉特征描述（或生成背景/纹理后再搭配自定义贴纸），不要反复重试被拒提示词。
6. **交付前自检（不要用离线脚本自绘代替键设预览）**：调用 \`validate_skin(scope="project")\` 确认 0 项错误，并逐条处理 \`STAT_STYLE\`/\`TIP\` 遮蔽、跨键层级遮挡及皮肤信息告警；核对 \`Info.txt\` 中的 \`Name\`、\`Author\`、\`Description\` 与 \`SupportDarkMode\`（新建/重设计皮肤不可遗留模板原作者）；使用 \`switch_view\` 切换 \`light\` / \`dark\`、核心布局（如 \`py_9.ini\`、\`py_26.ini\`）及关键状态（默认、\`state=34\` 空格无语音、\`state=21\` 搜索）并调用 \`get_skin_preview\` 核验真实渲染效果、空格/回车状态、跨键贴纸遮挡与工具栏图标；若修改了 \`pop_menu_icons\`，用 \`view_image(slice=...)\` 核对关键切片；整体重设计后调用 \`update_skin_preview\` 刷新预览图。`

const BDA_SKILL = `## 皮肤格式技能（BDA）
- 当前面板的 appearanceConfig 是一个 JSON 文件，按键、候选栏以及 imageStyles / textStyles / colorStyles 样式表都在同一个文件里。
- 按键通过样式引用（type 为 image/text/color，key 为样式表中的序号）指向样式；按键显示文字、字体、颜色要到被引用的 textStyles / colorStyles 条目中修改，不要改按键的动作字段。
- 优先用 read_json_paths 定位需要改动的样式条目（例如 textStyles/N、colorStyles/N），再用 set_json_values / set_json_value 修改；仅在路径不便表达时再用 read_project_file + replace_project_text 做精确小片段替换。同一样式可能被多个按键共享，需在总结中说明影响范围。
- **皮肤信息与作者**：\`Info.txt\`（若另有 \`light/skin/Info.txt\`、\`dark/skin/Info.txt\` 须同步）使用 INI 全局区 \`""\` 保存 \`Name\`（展示名，不带后缀）、\`Author\`（作者）、\`Description\`（简介）、\`SupportDarkMode\` 等字段，可用 \`set_ini_values\` 修改，每行 UTF-8 不超过 127 字节。基于内置模板新建或整套原创重设计时须更新名称、作者与简介（不可遗留模板原作者）；修改用户导入皮肤时默认保留原署名。`

// 规则须与 ssf/ssf-parts.ts、ssf/ssf-keymap.ts 的实际解析保持一致。
const SSF_SKILL = `## 皮肤格式技能（搜狗 SSF）

### 文件分工
- \`phoneTheme.ini\`：\`[General]\` 节保存皮肤信息与作者——\`skin_name\`（皮肤名称）、\`skin_author\`（作者）、\`skin_tip\`（简介说明）、\`skin_contact\`（联系方式，可选）、\`skin_version\` / \`skin_version_self\`（版本号）。基于模板新建或整套原创重设计时须同步更新 \`skin_name\`、\`skin_author\`、\`skin_tip\`（不可遗留模板原作者）；修改用户导入皮肤时默认保留原作者署名。
- \`time.ini\`：哪个外观文件夹（statusN）在哪些时段显示；中午显示的是白天外观，另一个是夜间外观。
- \`<分辨率>/<statusN>/phoneSkin.ini\`：当前外观的主文件，按键类、背景图、文字颜色、候选栏、键盘背景都在这里。
- \`<分辨率>/<statusN>/keys.ini\`：按键前景图（FG_IMAGES、FG_RECT）和按键动画引用（ANIM_STYLE）。
- \`<分辨率>/<statusN>/anim.ini\`：按键动画。
- \`default/sound_android.ini\`：按键音效。[Key] 是默认音效；sound= 填 default/ 下的音频文件名（不含扩展名）。
- 图片先在 statusN 文件夹找，找不到再依次找 \`<分辨率>/\`、\`default/\`。

### 解析规则（最重要）
- 搜狗皮肤不含按键位置：按键排布由搜狗输入法决定，不能增删按键或改几何，只改视觉。
- 按键类是配置节：全键字母 [Key_A]，九键字母组 [Key_ABC]，九键功能键 [Key_Backspace]、[Key_Enter]，全键功能键加 _Qwerty（[Key_Backspace_Qwerty]）。横屏先读 _Land 变体（[Key_A_Land]）。
- 背景：按键类的 BG_IMAGES=段名，该段的 NORMAL / PRESSED（以及 DISABLED、NORMAL_ON、PRESSED_ON）是各状态图片。值格式 \`图片.png,左,右,上,下\`，后四个数是九宫格可拉伸的像素区间，换图时保留。
- 按键类没有可用的 BG_IMAGES 时用共享默认段：九键 KeyBg_Default、功能键 KeyBg_Function、空格 KeyBg_Space；全键 KeyBg_Default_Latin、KeyBg_Function_Qwerty、KeyBg_Space_Qwerty。
- 前景：keys.ini 里按键类的 FG_IMAGES=段名，该段 NORMAL / PRESSED 是前景图，FG_RECT=左,上,右,下 是按键内的比例坐标；没有时用 phoneSkin.ini 按键类的 ICON / ICON_PRESSED。
- 文字颜色：TEXT_COLOR / TEXT_COLOR_PRESSED，格式 0xAARRGGBB。按键类自己没写时依次用：全键 TextStyle_Qwerty、九键 TextStyle_Phone_Label（功能键 TextStyle_FuncKey_26char / TextStyle_FuncKey_T9，空格 TextStyle_Space_Label），最后 TextStyle。功能键图标颜色在 [General] ICON_COLOR / HIGH_LIGHT_ICON_COLOR。
- 键盘背景 [RootView] BG_IMAGE；候选栏 [CandidateView] BG_IMAGE=段名，该段 NORMAL 是候选栏图片；候选字 [TextStyle_Candidate]、首选 [TextStyle_Candidate_Highlight]；输入码 [ComposingView] BG_COLOR 与 [TextStyle_Composing]。
- 同名配置节可能出现两次，第一次出现的值生效。

### 推荐工作流
1. 用 read_ini_sections 读取目标按键类，按上面的规则找到真正提供背景、前景或颜色的段，再读取那个段。
2. 共享段（默认背景、TextStyle）会影响同类的所有按键；只改一个键时，用 add_ini_section 复制出新段（如 SMA_Key_A），再让该按键类的 BG_IMAGES 指向它，或把 TEXT_COLOR 写进按键类自己的节。
3. 图片颜色要改像素时，按段里的文件名用 view_image / recolor_image / recolor_images 修改对应 PNG；多处 INI 修改优先用 set_ini_values 合并写入，确认返回无误即可，无需逐节复读。`

const SXI_SKILL = `## 皮肤格式技能（SXI 手心皮肤）
- 唯一数据源是 skin.json，按片段授权给你，路径形如 \`skin.json/<主题>/<段>/...\`（default 为浅色，night 为深色），全部是 JSON：
  - \`skin.json/info\`：皮肤元数据信息，包含 \`name\`（皮肤名称）、\`author\`（作者）、\`description\`（简介说明）、\`dark_mode\`（深色标记）。基于模板新建或整套原创重设计时须用 \`set_json_values\` 同步更新 \`name\`、\`author\`、\`description\`（不可遗留模板原作者）；修改用户导入皮肤时默认保留原署名。
  - \`skin.json/<主题>/<port_layout|land_layout>/b/<面板类型>\`：面板布局（full26Pinyin、t9Pinyin、defaultGlobal 为全局面板配置等）。board.size 为面板尺寸 [宽,高]；keys 数组是按键：id、rect（显示区 [[x,y],[宽,高]]）、hit_rect（触摸区）、values（扁平 [类型,值,…]，类型 0 上 1 下 2 左 3 右 4 点击 5 显示 6 长按）、b（样式引用）；key_fix 是状态补丁（对应 INI 的 TIPn）。
  - \`.../c/<名>\` 候选栏，\`.../h/<名>\` 气泡。
  - \`skin.json/<主题>/<s_info|s_port|s_land>/ss_1\`：样式表（s_port/s_land 是竖屏/横屏实际生效的样式，优先于 s_info）；\`.../info/<图片名>\`：该图片的切片数组（rect1 源矩形，rect2 拉伸内区）。
- 当前选择里的配置节 KEYn 对应布局片段 keys 中 id 为 "n" 的按键，TIPn 对应 key_fix/n。
- 样式引用：b.base_b=N 是背景样式 ss_1/N；b.base_f=[A,B,…] 每个数字 N 依次查 ss_1/N，再查 ss_1/⌊N/100⌋ 作为字体与颜色回退；b.base_o 是对应的偏移。
- 样式条目字段：s_1 文字（text 显示文字，f_s 字号，f_w 字重，f_n 字体，c_normal / c_hl 常态 / 按下颜色，RRGGBB 或 AARRGGBB）；s_2 图片（normal / hl 为 \`图片名,切片序号\`）；s_3 边框（size、color）。
- 工作流：在布局片段里找到按键的 b，再用 read_json_paths 直接读取样式片段的 ss_1/N（不要分页通读整张样式表），确认后用 set_json_values（多处）或 set_json_value（单处）改具体字段（例如 ss_1/118/s_1/c_normal）。样式可能被多个按键、多个面板共享，在总结里说明影响。
- 不能新增或删除按键、样式条目与文件；图片像素用图片工具修改。`

export function aiSkinSkill(format: ExportFormat): string {
  return format === "bda" ? BDA_SKILL : format === "ssf" ? SSF_SKILL : format === "sxi" ? SXI_SKILL : INI_SKILL
}
