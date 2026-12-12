import { pushChange, trimHistory, type Change } from "./history"

/** Compact many gesture snapshots to first-before / final-after, preserving order across kind switches. */
function compactGestureChanges(changes: readonly Change[]): Change[] {
  const result: Change[] = []
  const lastByPath = new Map<string, number>()
  const visit = (change: Change) => {
    if (change.kind === "batch") { change.changes.forEach(visit); return }
    const at = lastByPath.get(change.path)
    const previous = at === undefined ? undefined : result[at]
    if (previous && previous.kind === change.kind) {
      if (previous.kind === "text" && change.kind === "text") previous.after = change.after
      else if (previous.kind === "bytes" && change.kind === "bytes") previous.after = change.after
    } else {
      lastByPath.set(change.path, result.length)
      result.push({ ...change })
    }
  }
  changes.forEach(visit)
  return result
}

export function createGestureHistory() {
  let active: { token: object; stack: Change[]; entry: Extract<Change, { kind: "batch" }> } | undefined
  return (stack: Change[], change: Change, token?: object, coalesce = false): void => {
    if (!token) {
      active = undefined
      pushChange(stack, change, coalesce)
      return
    }
    if (active?.token === token && active.stack === stack && stack.at(-1) === active.entry) {
      active.entry.changes = compactGestureChanges([...active.entry.changes, change])
    } else {
      const entry: Extract<Change, { kind: "batch" }> = { kind: "batch", changes: compactGestureChanges([change]) }
      stack.push(entry)
      trimHistory(stack)
      active = { token, stack, entry }
    }
  }
}
