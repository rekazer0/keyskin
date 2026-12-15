import { invoke } from "@tauri-apps/api/core"
import { element } from "./dom-element.ts"
import { formatMcpInstance, type McpInstanceInfo } from "./mcp-instance.ts"

export type { McpInstanceInfo }

export type McpScope = "panel" | "project"

export interface McpSettings {
  enabled: boolean
  port: number
  allowWrite: boolean
  defaultScope: McpScope
}

export interface McpApiKeyInfo {
  id: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
  enabled: boolean
}

export interface McpStatus {
  running: boolean
  endpoint: string | null
  port: number | null
  error: string | null
}

export interface McpState {
  settings: McpSettings
  keys: McpApiKeyInfo[]
  status: McpStatus
  configPath: string
  instance?: McpInstanceInfo
  activeInstance?: McpInstanceInfo | null
}

export interface CreatedMcpApiKey {
  key: McpApiKeyInfo
  secret: string
  state: McpState
}

export interface McpSettingsController {
  load(): Promise<McpState | undefined>
  begin(): void
  cancel(): void
  dirty(): boolean
  save(): Promise<void>
}

interface McpSettingsOptions {
  desktop: boolean
  confirmDelete: (key: McpApiKeyInfo) => Promise<boolean>
  onStateChange?: (state: McpState) => void
}

const DEFAULT_SETTINGS: McpSettings = {
  enabled: false,
  port: 23579,
  allowWrite: true,
  defaultScope: "project",
}

export function formatMcpClientConfig(endpoint: string, token = "<替换为你的密钥>"): string {
  return JSON.stringify({
    mcpServers: {
      keyskin: {
        url: endpoint,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  }, null, 2)
}

export function formatMcpAiPrompt(endpoint: string, token: string): string {
  return [
    "请帮我配置并启用键设（KeySkin）本地 MCP 服务（Streamable HTTP）：",
    "- 名称：keyskin",
    `- 地址：${endpoint}`,
    `- 请求头：Authorization: Bearer ${token}`,
    "请按当前客户端的 MCP 配置格式新增或更新该服务（保留其他配置），启用后若可直接调用请先运行 get_skin_context 验证连接，需要重启请提示我。",
    "若未打开皮肤，请用 list_project_templates 列出内置皮肤，让我选择一个或自行上传，等我选择后再继续。",
  ].join("\n")
}

function sameSettings(a: McpSettings, b: McpSettings): boolean {
  return a.enabled === b.enabled
    && a.port === b.port
    && a.allowWrite === b.allowWrite
    && a.defaultScope === b.defaultScope
}

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return ""
  }
}

async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return
    }
  } catch {}
  const fallback = document.createElement("textarea")
  fallback.value = value
  fallback.style.position = "fixed"
  fallback.style.opacity = "0"
  document.body.append(fallback)
  fallback.select()
  document.execCommand("copy")
  fallback.remove()
}

export function initializeMcpSettings(section: HTMLElement, options: McpSettingsOptions): McpSettingsController {
  const enabledInput = section.querySelector<HTMLInputElement>("#mcp-enabled")!
  const portInput = section.querySelector<HTMLInputElement>("#mcp-port")!
  const allowWriteInput = section.querySelector<HTMLInputElement>("#mcp-allow-write")!
  const scopeSelect = section.querySelector<HTMLSelectElement>("#mcp-default-scope")!
  const statusText = section.querySelector<HTMLElement>("#mcp-status-text")!
  const instanceText = section.querySelector<HTMLElement>("#mcp-instance-text")
  const copyEndpointButton = section.querySelector<HTMLButtonElement>("#mcp-copy-endpoint")!
  const copyConfigButton = section.querySelector<HTMLButtonElement>("#mcp-copy-config")!
  const keyNameInput = section.querySelector<HTMLInputElement>("#mcp-key-name")!
  const createKeyButton = section.querySelector<HTMLButtonElement>("#mcp-key-create-button")!
  const secretBanner = section.querySelector<HTMLElement>("#mcp-created-secret")!
  const secretCloseButton = section.querySelector<HTMLButtonElement>("#mcp-created-secret-close")!
  const secretValue = section.querySelector<HTMLElement>("#mcp-created-secret-value")!
  const copySecretButton = section.querySelector<HTMLButtonElement>("#mcp-copy-secret")!
  const copySecretPromptButton = section.querySelector<HTMLButtonElement>("#mcp-copy-secret-prompt")!
  const copySecretConfigButton = section.querySelector<HTMLButtonElement>("#mcp-copy-secret-config")!
  const keysStatus = section.querySelector<HTMLElement>("#mcp-keys-status")!
  const keysList = section.querySelector<HTMLUListElement>("#mcp-keys-list")!
  const configPathEl = section.querySelector<HTMLElement>("#mcp-configuration-path")!

  let saved: McpSettings = { ...DEFAULT_SETTINGS }
  let draft: McpSettings = { ...DEFAULT_SETTINGS }
  let latestState: McpState | undefined
  let activeSecret = ""
  let activeSecretKeyId = ""
  let loaded = false
  let editing = false
  let busy = false

  const emitChange = () => section.dispatchEvent(new Event("change", { bubbles: true }))

  const setKeysStatus = (text: string, state: "idle" | "success" | "error" = "idle") => {
    keysStatus.textContent = text
    keysStatus.hidden = !text
    if (state === "idle") delete keysStatus.dataset.state
    else keysStatus.dataset.state = state
  }

  const currentEndpoint = () => latestState?.status.endpoint ?? `http://127.0.0.1:${draft.port || DEFAULT_SETTINGS.port}/mcp`

  const flashButtonLabel = (button: HTMLButtonElement, temporary: string) => {
    const original = button.dataset.originalLabel ?? (button.textContent ?? "")
    button.dataset.originalLabel = original
    button.textContent = temporary
    window.clearTimeout(Number(button.dataset.resetTimer || 0))
    const timer = window.setTimeout(() => { button.textContent = original }, 1400)
    button.dataset.resetTimer = String(timer)
  }

  const renderForm = () => {
    enabledInput.checked = draft.enabled
    portInput.value = String(draft.port)
    allowWriteInput.checked = draft.allowWrite
    scopeSelect.value = draft.defaultScope
  }

  const renderStatus = () => {
    const status = latestState?.status
    if (status?.error) {
      statusText.textContent = `启动失败：${status.error}`
      statusText.dataset.state = "error"
      copyEndpointButton.disabled = true
    } else if (status?.running && status.endpoint) {
      statusText.textContent = `运行中 · ${status.endpoint}`
      statusText.dataset.state = "running"
      copyEndpointButton.disabled = false
    } else if (saved.enabled) {
      statusText.textContent = "已启用（等待启动）"
      delete statusText.dataset.state
      copyEndpointButton.disabled = true
    } else {
      statusText.textContent = "未启用"
      delete statusText.dataset.state
      copyEndpointButton.disabled = true
    }
    configPathEl.textContent = latestState?.configPath ?? ""
    if (instanceText) {
      const current = latestState?.instance
      const active = latestState?.activeInstance ?? undefined
      if (status?.running && (active || current)) {
        const target = active ?? current!
        instanceText.textContent = `当前连接实例：${formatMcpInstance(target)}`
        instanceText.title = target.executablePath || target.bundlePath || ""
        delete instanceText.dataset.state
        instanceText.hidden = false
      } else if (active && (!current || active.instanceId !== current.instanceId)) {
        const selfSummary = current ? `当前窗口：${formatMcpInstance(current)} · ` : ""
        instanceText.textContent = `${selfSummary}当前 MCP 连接实例：${formatMcpInstance(active)}`
        instanceText.title = active.executablePath || active.bundlePath || ""
        instanceText.dataset.state = "warning"
        instanceText.hidden = false
      } else if (current) {
        instanceText.textContent = `当前应用实例：${formatMcpInstance(current)}`
        instanceText.title = current.executablePath || current.bundlePath || ""
        delete instanceText.dataset.state
        instanceText.hidden = false
      } else {
        instanceText.textContent = ""
        instanceText.title = ""
        delete instanceText.dataset.state
        instanceText.hidden = true
      }
    }
  }

  const renderKeys = () => {
    const keys = latestState?.keys ?? []
    if (!keys.length) {
      const empty = element("li", "mcp-key-empty")
      empty.textContent = "尚未创建访问密钥"
      keysList.replaceChildren(empty)
      return
    }
    keysList.replaceChildren(...keys.map((key) => {
      const item = element("li", "mcp-key-item")
      item.dataset.enabled = String(key.enabled)
      item.dataset.keyId = key.id

      const info = element("div", "mcp-key-info")
      const title = element("div", "mcp-key-title")
      const name = element("strong")
      name.textContent = key.name
      const prefix = element("code", "mcp-key-prefix")
      prefix.textContent = `${key.prefix}…`
      const badge = element("span", "ui-badge")
      badge.dataset.variant = key.enabled ? "accent" : "pill"
      badge.textContent = key.enabled ? "已启用" : "已停用"
      title.append(name, prefix, badge)

      const meta = element("small", "mcp-key-meta")
      const created = `创建于 ${formatTimestamp(key.createdAt)}`
      const used = key.lastUsedAt ? `最近使用 ${formatTimestamp(key.lastUsedAt)}` : "未使用"
      meta.textContent = `${created} · ${used}`
      info.append(title, meta)

      const actions = element("div", "mcp-key-actions")
      const toggleButton = element("button", "ui-button")
      toggleButton.type = "button"
      toggleButton.dataset.size = "sm"
      toggleButton.textContent = key.enabled ? "停用" : "启用"
      toggleButton.disabled = busy
      toggleButton.addEventListener("click", () => void toggleKey(key))

      const deleteButton = element("button", "ui-button")
      deleteButton.type = "button"
      deleteButton.dataset.size = "sm"
      deleteButton.dataset.variant = "danger"
      deleteButton.textContent = "删除"
      deleteButton.disabled = busy
      deleteButton.addEventListener("click", () => void deleteKey(key))

      actions.append(toggleButton, deleteButton)
      item.append(info, actions)
      return item
    }))
  }

  const applyState = (state: McpState, resetDraft = false) => {
    latestState = state
    saved = { ...state.settings }
    if (!editing || resetDraft) {
      draft = { ...state.settings }
      renderForm()
    }
    renderStatus()
    renderKeys()
    options.onStateChange?.(state)
  }

  const hideSecret = () => {
    activeSecret = ""
    activeSecretKeyId = ""
    secretValue.textContent = ""
    secretBanner.hidden = true
  }

  const readScope = (): McpScope => scopeSelect.value === "panel" ? "panel" : DEFAULT_SETTINGS.defaultScope

  const readControlsToDraft = () => {
    const parsedPort = Number.parseInt(portInput.value, 10)
    draft = {
      enabled: enabledInput.checked,
      port: Number.isFinite(parsedPort) ? parsedPort : draft.port,
      allowWrite: allowWriteInput.checked,
      defaultScope: readScope(),
    }
    emitChange()
  }

  const createKey = async () => {
    if (!options.desktop || busy) return
    const name = keyNameInput.value.trim()
    if (!name) {
      setKeysStatus("请先填写密钥名称。", "error")
      keyNameInput.focus()
      return
    }
    busy = true
    createKeyButton.disabled = true
    setKeysStatus("")
    try {
      const created = await invoke<CreatedMcpApiKey>("create_mcp_api_key", { name })
      keyNameInput.value = ""
      activeSecret = created.secret
      activeSecretKeyId = created.key.id
      secretValue.textContent = created.secret
      secretBanner.hidden = false
      applyState(created.state, false)
      setKeysStatus(`已创建密钥「${created.key.name}」。`, "success")
    } catch (error) {
      setKeysStatus(`创建密钥失败：${error instanceof Error ? error.message : String(error)}`, "error")
    } finally {
      busy = false
      createKeyButton.disabled = false
      renderKeys()
    }
  }

  const toggleKey = async (key: McpApiKeyInfo) => {
    if (!options.desktop || busy) return
    busy = true
    renderKeys()
    setKeysStatus("")
    try {
      const state = await invoke<McpState>("toggle_mcp_api_key", { id: key.id, enabled: !key.enabled })
      applyState(state, false)
      setKeysStatus(key.enabled ? `已停用密钥「${key.name}」。` : `已启用密钥「${key.name}」。`, "success")
    } catch (error) {
      setKeysStatus(`更新密钥状态失败：${error instanceof Error ? error.message : String(error)}`, "error")
    } finally {
      busy = false
      renderKeys()
    }
  }

  const deleteKey = async (key: McpApiKeyInfo) => {
    if (!options.desktop || busy) return
    if (!await options.confirmDelete(key)) return
    busy = true
    renderKeys()
    setKeysStatus("")
    try {
      const state = await invoke<McpState>("delete_mcp_api_key", { id: key.id })
      if (key.id === activeSecretKeyId) hideSecret()
      applyState(state, false)
      setKeysStatus(`已删除密钥「${key.name}」。`, "success")
    } catch (error) {
      setKeysStatus(`删除密钥失败：${error instanceof Error ? error.message : String(error)}`, "error")
    } finally {
      busy = false
      renderKeys()
    }
  }

  enabledInput.addEventListener("change", readControlsToDraft)
  portInput.addEventListener("input", readControlsToDraft)
  portInput.addEventListener("change", readControlsToDraft)
  allowWriteInput.addEventListener("change", readControlsToDraft)
  scopeSelect.addEventListener("change", readControlsToDraft)

  createKeyButton.addEventListener("click", () => void createKey())
  keyNameInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    void createKey()
  })
  secretCloseButton.addEventListener("click", hideSecret)
  copyEndpointButton.addEventListener("click", async () => {
    await copyText(currentEndpoint())
    flashButtonLabel(copyEndpointButton, "已复制")
  })
  copyConfigButton.addEventListener("click", async () => {
    await copyText(formatMcpClientConfig(currentEndpoint()))
    flashButtonLabel(copyConfigButton, "已复制配置")
  })
  copySecretButton.addEventListener("click", async () => {
    if (!activeSecret) return
    await copyText(activeSecret)
    flashButtonLabel(copySecretButton, "已复制密钥")
  })
  copySecretPromptButton.addEventListener("click", async () => {
    if (!activeSecret) return
    await copyText(formatMcpAiPrompt(currentEndpoint(), activeSecret))
    flashButtonLabel(copySecretPromptButton, "已复制提示词")
  })
  copySecretConfigButton.addEventListener("click", async () => {
    if (!activeSecret) return
    await copyText(formatMcpClientConfig(currentEndpoint(), activeSecret))
    flashButtonLabel(copySecretConfigButton, "已复制配置")
  })

  renderForm()
  renderStatus()
  renderKeys()

  return {
    async load() {
      if (!options.desktop) return undefined
      const state = await invoke<McpState>("load_mcp_state")
      loaded = true
      applyState(state, !editing)
      return state
    },
    begin() {
      editing = true
      draft = { ...saved }
      renderForm()
    },
    cancel() {
      editing = false
      draft = { ...saved }
      renderForm()
      hideSecret()
      setKeysStatus("")
    },
    dirty() {
      if (!options.desktop || !loaded) return false
      return !sameSettings(draft, saved)
    },
    async save() {
      if (!options.desktop) return
      const port = Number.parseInt(portInput.value, 10)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error("MCP 监听端口必须在 1024 到 65535 之间")
      }
      const next: McpSettings = {
        enabled: enabledInput.checked,
        port,
        allowWrite: allowWriteInput.checked,
        defaultScope: readScope(),
      }
      const state = await invoke<McpState>("save_mcp_settings", { settings: next })
      loaded = true
      editing = false
      applyState(state, true)
    },
  }
}
