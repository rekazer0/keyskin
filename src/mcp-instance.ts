export interface McpInstanceInfo {
  instanceId: string
  appName: string
  version: string
  mode: "dev" | "release" | string
  pid: number
  executablePath: string
  bundlePath?: string | null
  webviewOrigin?: string | null
  windowTitle?: string | null
  endpoint?: string | null
  port?: number | null
  label: string
}

export function formatMcpInstance(instance: McpInstanceInfo): string {
  const modeLabel = instance.mode === "dev" ? "开发版" : instance.mode === "release" ? "正式版" : instance.mode
  const base = instance.label || `${instance.appName} v${instance.version}（${modeLabel} · PID ${instance.pid}）`
  const location = instance.bundlePath || instance.executablePath
  const details = [
    instance.endpoint || undefined,
    instance.webviewOrigin || undefined,
    location || undefined,
  ].filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index)
  return details.length ? `${base} · ${details.join(" · ")}` : base
}
