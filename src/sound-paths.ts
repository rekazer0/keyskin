import type { IniDocument } from "./ini.ts"

export const SOUND_ACCEPT = ".ogg,.wav,.aiff,.aif,.mp3,audio/ogg,audio/wav,audio/x-aiff,audio/mpeg"

export function isSoundPath(path: string): boolean {
  return /\.(?:ogg|wav|aiff?|caf|mp3)$/i.test(path)
}

export function soundMimeType(path: string): string {
  if (/\.ogg$/i.test(path)) return "audio/ogg"
  if (/\.wav$/i.test(path)) return "audio/wav"
  if (/\.aiff?$/i.test(path)) return "audio/x-aiff"
  if (/\.caf$/i.test(path)) return "audio/x-caf"
  if (/\.mp3$/i.test(path)) return "audio/mpeg"
  return "application/octet-stream"
}

export function soundResourcePaths(
  names: readonly string[],
  theme: string,
  orientation: string,
): string[] {
  const roots = [`${theme}/skin/${orientation}/res/`, `${theme}/skin/res/`]
  const relative = new Set<string>()
  return roots.flatMap((root) => names
    .filter((path) => path.startsWith(root) && isSoundPath(path))
    .sort()
    .flatMap((path) => {
      const name = path.slice(root.length)
      if (relative.has(name)) return []
      relative.add(name)
      return [path]
    }))
}

export function soundPathForFilename(
  names: readonly string[],
  theme: string,
  orientation: string,
  filename: string,
): string | undefined {
  const clean = filename.trim().split(/[\\/]/).pop()
  if (!clean) return
  const stem = clean.replace(/\.(?:ogg|wav|aiff?|caf|mp3)$/i, "").toLowerCase()
  const paths = soundResourcePaths(names, theme, orientation)
  const name = (path: string) => (path.split("/").pop() ?? path).toLowerCase()
  return paths.find((path) => name(path) === clean.toLowerCase())
    ?? paths.find((path) => name(path).replace(/\.(?:ogg|wav|aiff?|caf|mp3)$/i, "") === stem)
}

export function soundStyleForKey(
  layout: IniDocument,
  section: string,
  general?: IniDocument,
): string | undefined {
  return layout.get(section, "SOUND_STYLE")?.trim()
    || layout.get("PANEL", "SOUND_STYLE")?.trim()
    || general?.get("PANEL", "SOUND_STYLE")?.trim()
    || undefined
}

export function soundFilenameForKey(
  layout: IniDocument,
  section: string,
  styles: IniDocument,
  general?: IniDocument,
): string | undefined {
  const styleID = soundStyleForKey(layout, section, general)
  return styleID ? styles.get(`STYLE${styleID}`, "PRESS_SOUND_PATH")?.trim() || undefined : undefined
}
