import { isTauri } from "./platform"
import { type RecentFile } from "./types"

const recentFilesKey = "recent-files"
const recentFilesMigratedKey = "recent-files-migrated"
const fileRetentionLimitKey = "recent-history-limit"
const defaultFileRetentionLimit = 27

export interface ProjectIndexState {
  entries: RecentFile[]
  retentionLimit?: number | null
  path: string
}

let cachedEntries: RecentFile[] | undefined
let cachedRetentionLimit: number | undefined
let nativeIndexAvailable: boolean | undefined
let indexFilePath = ""
let writeGeneration = 0
let indexQueue: Promise<void> = Promise.resolve()
let onIndexUpdated: (() => void) | undefined

function normalizeLimit(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : Number(value)
  return Number.isInteger(num) && num >= 0 && num <= 0x7fffffff ? num : undefined
}

function parseEntries(raw: unknown): RecentFile[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (item): item is RecentFile =>
      Boolean(item)
      && typeof item.path === "string"
      && typeof item.name === "string"
      && typeof item.at === "number"
      && (item.projectName === undefined || typeof item.projectName === "string")
      && (item.source === undefined || typeof item.source === "string"),
  )
}

function isProjectIndexState(value: unknown): value is ProjectIndexState {
  return Boolean(value)
    && typeof value === "object"
    && Array.isArray((value as ProjectIndexState).entries)
    && typeof (value as ProjectIndexState).path === "string"
}

function readLocalRecentFiles(): RecentFile[] {
  try {
    return parseEntries(JSON.parse(localStorage.getItem(recentFilesKey) || "[]"))
  } catch {
    return []
  }
}

function writeLocalRecentFiles(entries: RecentFile[]): void {
  try {
    if (entries.length) localStorage.setItem(recentFilesKey, JSON.stringify(entries))
    else localStorage.removeItem(recentFilesKey)
  } catch {}
}

function readLocalRetentionLimit(): number | undefined {
  try {
    const raw = localStorage.getItem(fileRetentionLimitKey)
    return raw === null ? undefined : normalizeLimit(raw)
  } catch {
    return undefined
  }
}

function shouldUseLocalStorage(): boolean {
  return !isTauri() || nativeIndexAvailable === false
}

function applyNativeState(state: ProjectIndexState, generation?: number): void {
  nativeIndexAvailable = true
  indexFilePath = state.path
  if (generation !== undefined && generation !== writeGeneration) return
  cachedEntries = parseEntries(state.entries)
  const limit = state.retentionLimit == null ? undefined : normalizeLimit(state.retentionLimit)
  if (limit !== undefined) cachedRetentionLimit = limit
  onIndexUpdated?.()
}

function fallbackToLocalStorage(): void {
  nativeIndexAvailable = false
  if (cachedEntries !== undefined) writeLocalRecentFiles(cachedEntries)
  if (cachedRetentionLimit !== undefined) {
    try { localStorage.setItem(fileRetentionLimitKey, String(cachedRetentionLimit)) } catch {}
  }
}

export function setProjectIndexObserver(observer: () => void): void {
  onIndexUpdated = observer
}

export function currentProjectIndexPath(): string {
  return indexFilePath
}

export function projectIndexRetentionLimit(): number {
  if (nativeIndexAvailable === true && cachedRetentionLimit !== undefined) return cachedRetentionLimit
  return cachedRetentionLimit ?? readLocalRetentionLimit() ?? defaultFileRetentionLimit
}

export function readProjectIndexEntries(): RecentFile[] {
  if (nativeIndexAvailable === true) return cachedEntries ?? []
  if (cachedEntries !== undefined && isTauri()) return cachedEntries
  return readLocalRecentFiles()
}

export function waitForProjectIndex(): Promise<void> {
  return indexQueue
}

export function refreshProjectIndex(): Promise<void> {
  if (!isTauri() || nativeIndexAvailable === false) return Promise.resolve()
  const task = indexQueue.then(async () => {
    const generation = writeGeneration
    let needsMigration = false
    let legacyEntries: RecentFile[] | undefined
    let legacyLimit: number | undefined
    try {
      needsMigration = localStorage.getItem(recentFilesMigratedKey) !== "1"
      if (needsMigration) {
        const parsed = readLocalRecentFiles()
        if (parsed.length) legacyEntries = parsed
        legacyLimit = readLocalRetentionLimit()
      }
    } catch {}
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      const result = await invoke<ProjectIndexState | null>("load_project_index", {
        legacyEntries,
        legacyLimit,
      })
      if (isProjectIndexState(result)) {
        if (needsMigration) {
          try {
            localStorage.removeItem(recentFilesKey)
            localStorage.setItem(recentFilesMigratedKey, "1")
          } catch {}
        }
        applyNativeState(result, generation)
      } else {
        fallbackToLocalStorage()
      }
    } catch {
      if (nativeIndexAvailable === undefined) fallbackToLocalStorage()
    }
  })
  indexQueue = task.catch(() => {})
  return task
}

export function upsertProjectIndexEntry(
  path: string,
  name: string,
  source = "",
  replacedPath = "",
  projectName?: string,
): RecentFile[] {
  const records = readProjectIndexEntries()
  const previous = records.find(item => item.path === path)
  if (!replacedPath && path.startsWith("template:")) projectName ??= previous?.projectName
  const entry: RecentFile = {
    path,
    name: projectName || name,
    projectName: projectName || undefined,
    at: Date.now(),
    source: source || previous?.source,
  }
  const next = [entry, ...records.filter(item => item.path !== path && item.path !== replacedPath)]
  const limit = projectIndexRetentionLimit()
  const trimmed = limit ? next.slice(0, limit) : next
  cachedEntries = trimmed

  if (shouldUseLocalStorage()) {
    writeLocalRecentFiles(trimmed)
    return trimmed
  }

  const generation = ++writeGeneration
  const task = indexQueue.then(async () => {
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      const result = await invoke<ProjectIndexState | null>("upsert_project_index_entry", {
        entry,
        replacedPath: replacedPath || undefined,
        limit,
      })
      if (isProjectIndexState(result)) applyNativeState(result, generation)
      else fallbackToLocalStorage()
    } catch {
      if (nativeIndexAvailable === undefined) fallbackToLocalStorage()
    }
  })
  indexQueue = task.catch(() => {})
  return trimmed
}

export function removeProjectIndexEntries(paths: ReadonlySet<string>): RecentFile[] {
  const remaining = readProjectIndexEntries().filter(item => !paths.has(item.path))
  cachedEntries = remaining

  if (shouldUseLocalStorage()) {
    writeLocalRecentFiles(remaining)
    return remaining
  }

  const generation = ++writeGeneration
  const list = [...paths]
  const task = indexQueue.then(async () => {
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      const result = await invoke<ProjectIndexState | null>("remove_project_index_entries", { paths: list })
      if (isProjectIndexState(result)) applyNativeState(result, generation)
      else fallbackToLocalStorage()
    } catch {
      if (nativeIndexAvailable === undefined) fallbackToLocalStorage()
    }
  })
  indexQueue = task.catch(() => {})
  return remaining
}

export function clearProjectIndexEntries(): void {
  cachedEntries = []

  if (shouldUseLocalStorage()) {
    writeLocalRecentFiles([])
    return
  }

  const generation = ++writeGeneration
  const task = indexQueue.then(async () => {
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      const result = await invoke<ProjectIndexState | null>("clear_project_index")
      if (isProjectIndexState(result)) applyNativeState(result, generation)
      else fallbackToLocalStorage()
    } catch {
      if (nativeIndexAvailable === undefined) fallbackToLocalStorage()
    }
  })
  indexQueue = task.catch(() => {})
}

export function saveProjectIndexRetentionLimit(limit: number): boolean {
  const normalized = normalizeLimit(limit)
  if (normalized === undefined || normalized === projectIndexRetentionLimit()) return false
  cachedRetentionLimit = normalized
  const saved = readProjectIndexEntries()
  const trimmed = normalized && saved.length > normalized ? saved.slice(0, normalized) : saved
  cachedEntries = trimmed

  if (shouldUseLocalStorage()) {
    try { localStorage.setItem(fileRetentionLimitKey, String(normalized)) } catch {}
    if (trimmed !== saved) writeLocalRecentFiles(trimmed)
    return trimmed !== saved
  }

  const generation = ++writeGeneration
  const task = indexQueue.then(async () => {
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      const result = await invoke<ProjectIndexState | null>("trim_project_index", { limit: normalized })
      if (isProjectIndexState(result)) applyNativeState(result, generation)
      else fallbackToLocalStorage()
    } catch {
      if (nativeIndexAvailable === undefined) fallbackToLocalStorage()
    }
  })
  indexQueue = task.catch(() => {})
  return trimmed !== saved
}

export function trimLocalProjectIndexIfNeeded(entries: RecentFile[], limit: number): RecentFile[] {
  const trimmed = limit && entries.length > limit ? entries.slice(0, limit) : entries
  if (trimmed !== entries) {
    cachedEntries = trimmed
    if (shouldUseLocalStorage()) writeLocalRecentFiles(trimmed)
  }
  return trimmed
}
