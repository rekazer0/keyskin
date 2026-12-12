import { decodeSkinText } from "./skin-text.ts"

export type XmlPlistValue =
  | string
  | number
  | boolean
  | XmlPlistValue[]
  | { [key: string]: XmlPlistValue }

type XmlPlistElement = { tag: string; children: XmlPlistElement[]; text: string }

const CONTAINER_TAGS = new Set(["plist", "array", "dict"])
const SCALAR_TAGS = new Set(["string", "integer", "real", "key", "data", "date"])

const MAX_PLIST_DEPTH = 256

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
}

function decodeEntities(text: string): string | undefined {
  let valid = true
  const decoded = text.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#[xX]([0-9a-fA-F]+));/g, (_, entity: string, dec?: string, hex?: string) => {
    if (dec !== undefined || hex !== undefined) {
      const codePoint = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16)
      if (
        !Number.isInteger(codePoint) ||
        codePoint < 1 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        valid = false
        return ""
      }
      return String.fromCodePoint(codePoint)
    }
    return NAMED_ENTITIES[entity] ?? _
  })
  return valid ? decoded : undefined
}

function parseElement(xml: string, start: number, depth = 0): { element: XmlPlistElement | undefined; next: number } {
  if (depth > MAX_PLIST_DEPTH) return { element: undefined, next: xml.length }
  let index = start
  while (index < xml.length) {
    const open = xml.indexOf("<", index)
    if (open < 0) return { element: undefined, next: xml.length }
    const close = xml.indexOf(">", open)
    if (close < 0) return { element: undefined, next: xml.length }
    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4)
      if (end < 0) return { element: undefined, next: xml.length }
      index = end + 3
      continue
    }
    if (xml.startsWith("<?", open) || xml.startsWith("<!", open)) {
      index = close + 1
      continue
    }
    const raw = xml.slice(open + 1, close).trim()
    index = close + 1
    if (raw.startsWith("/")) return { element: undefined, next: index }
    const selfClosing = raw.endsWith("/")
    const tag = (selfClosing ? raw.slice(0, -1) : raw).trim()
    if (!CONTAINER_TAGS.has(tag) && !SCALAR_TAGS.has(tag) && tag !== "true" && tag !== "false") {
      continue
    }
    const element: XmlPlistElement = { tag, children: [], text: "" }
    if (tag === "true" || tag === "false") {
      if (selfClosing) return { element, next: index }
      const end = xml.indexOf(`</${tag}>`, index)
      if (end < 0 || xml.slice(index, end).trim() !== "") return { element: undefined, next: xml.length }
      return { element, next: end + tag.length + 3 }
    }
    if (selfClosing) return { element, next: index }
    if (SCALAR_TAGS.has(tag)) {
      const end = xml.indexOf(`</${tag}>`, index)
      if (end < 0) return { element: undefined, next: xml.length }
      element.text = xml.slice(index, end)
      return { element, next: end + tag.length + 3 }
    }
    let cursor = index
    while (cursor < xml.length) {
      const child = parseElement(xml, cursor, depth + 1)
      if (!child.element) return { element, next: child.next }
      element.children.push(child.element)
      cursor = child.next
    }
    return { element, next: cursor }
  }
  return { element: undefined, next: xml.length }
}

function elementValue(element: XmlPlistElement, depth = 0): XmlPlistValue | undefined {
  if (depth > MAX_PLIST_DEPTH) return undefined
  switch (element.tag) {
    case "true":
      return true
    case "false":
      return false
    case "string":
    case "key":
    case "date": {
      const decoded = decodeEntities(element.text)
      return decoded === undefined ? undefined : decoded.trim()
    }
    case "integer": {
      const text = element.text.trim()
      if (!/^[+-]?\d+$/.test(text)) return undefined
      return Number(text)
    }
    case "real": {
      const text = element.text.trim()
      const value = Number(text)
      return Number.isFinite(value) && text !== "" ? value : undefined
    }
    case "data": {
      const decoded = decodeEntities(element.text)
      return decoded === undefined ? undefined : decoded.trim()
    }
    case "array": {
      const result: XmlPlistValue[] = []
      for (const child of element.children) {
        const value = elementValue(child, depth + 1)
        if (value === undefined) return undefined
        result.push(value)
      }
      return result
    }
    case "dict": {
      const result: { [key: string]: XmlPlistValue } = {}
      for (let index = 0; index < element.children.length; index += 2) {
        const keyElement = element.children[index]
        const valueElement = element.children[index + 1]
        if (!keyElement || !valueElement || keyElement.tag !== "key") return undefined
        const decodedKey = decodeEntities(keyElement.text)
        if (decodedKey === undefined) return undefined
        const value = elementValue(valueElement, depth + 1)
        if (value === undefined) return undefined
        Object.defineProperty(result, decodedKey.trim(), {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return result
    }
    case "plist": {
      const child = element.children[0]
      return child ? elementValue(child, depth + 1) : undefined
    }
    default:
      return undefined
  }
}

export function parseXmlPlist(bytes: Uint8Array): XmlPlistValue | undefined {
  const xml = decodeSkinText(bytes)
  if (xml === undefined) return undefined
  const root = parseElement(xml, 0).element
  if (!root) return undefined
  return elementValue(root)
}
