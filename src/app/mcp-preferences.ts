import { initializeMcpSettings, type McpApiKeyInfo, type McpSettingsController } from "../mcp-settings.ts"
import { ask } from "./ask"
import { settingsMcpPanel } from "./dom"
import { supportsMcp } from "./platform"

let controller: McpSettingsController | undefined
let editing = false

function ensureController(): McpSettingsController {
  return controller ??= initializeMcpSettings(settingsMcpPanel, {
    desktop: supportsMcp(),
    async confirmDelete(key: McpApiKeyInfo) {
      return await ask({
        title: `删除密钥「${key.name}」？`,
        detail: "删除后使用该密钥的 MCP 客户端将立即失去访问权限，此操作不可撤销。",
        deletion: true,
        actions: [
          { value: "cancel", label: "取消" },
          { value: "delete", label: "删除密钥", variant: "danger" },
        ],
      }) === "delete"
    },
  })
}

export async function loadMcpPreferences() {
  if (!supportsMcp()) return undefined
  const instance = ensureController()
  const state = await instance.load()
  if (editing && !instance.dirty()) instance.begin()
  return state
}

export const mcpSettingsDraft = {
  begin() {
    editing = true
    controller?.begin()
  },
  cancel() {
    if (editing) controller?.cancel()
    editing = false
  },
  dirty() {
    return controller?.dirty() ?? false
  },
  async save() {
    await controller?.save()
    editing = false
  },
}
