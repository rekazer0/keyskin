/** Pure byte-array, Base64 and unique copy-naming utilities. */

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  const len = a.length
  let index = 0
  if (len >= 16 && ((a.byteOffset & 3) === (b.byteOffset & 3))) {
    const lead = (4 - (a.byteOffset & 3)) & 3
    for (; index < lead; index++) {
      if (a[index] !== b[index]) return false
    }
    const words = (len - index) >> 2
    if (words > 0) {
      const a32 = new Uint32Array(a.buffer, a.byteOffset + index, words)
      const b32 = new Uint32Array(b.buffer, b.byteOffset + index, words)
      for (let w = 0; w < words; w++) {
        if (a32[w] !== b32[w]) return false
      }
      index += words << 2
    }
  }
  for (; index < len; index++) {
    if (a[index] !== b[index]) return false
  }
  return true
}

export function uniqueCopyBase(base: string, isTaken: (candidate: string) => boolean): string {
  let copy = `${base}_copy`
  for (let index = 2; isTaken(copy); index++) copy = `${base}_copy${index}`
  return copy
}
