# KeySkin Implicit Invariants: Formal Proofs & Counterexample Audit

**Scope**: Critical non-UI subsystems of KeySkin (`src/` TypeScript codecs, parsers, geometry, state/security modules, and `src-tauri/src/` native path security).
**Audited**: **46** load-bearing implicit invariants — **46 PROVEN** (**19 originally PROVEN + 14 High-severity FIXED & PROVEN + 13 Medium-severity FIXED & PROVEN**), **0 REFUTED**.

## Verification Artifacts

| Artifact | Purpose | Command |
|---|---|---|
| `tests/invariants-parsers.test.mjs` | Bounded exhaustive & fixed-invariant checks (Subsystem 1: 14 invariants) | `node --test tests/invariants-parsers.test.mjs` |
| `tests/invariants-codecs.test.mjs` | Bounded exhaustive & fixed-invariant checks (Subsystem 2: 14 invariants) | `node --test tests/invariants-codecs.test.mjs` |
| `tests/invariants-geometry.test.mjs` | Bounded exhaustive & fixed-invariant checks (Subsystem 3: 8 invariants) | `node --test tests/invariants-geometry.test.mjs` |
| `tests/invariants-state-security.test.mjs` | Bounded exhaustive & fixed-invariant checks (Subsystem 4: 10 invariants) | `node --test tests/invariants-state-security.test.mjs` |
| `scripts/repro-invariants.mjs` | Standalone live regression harness for all 27 originally refuted invariants (all 27/27 now `[HELD]`; `--strict` exits 0) | `node scripts/repro-invariants.mjs --strict` |

## Executive Summary

| Subsystem | Audited | Proven (Orig + Fixed) | Refuted | Remaining Refutations |
|---|---:|---:|---:|---:|
| 1. Parsers & Serializers | 14 | 14 (5 + 9) | 0 | None (0 High, 0 Medium) |
| 2. Binary Codecs & Converters | 14 | 14 (6 + 8) | 0 | None (0 High, 0 Medium) |
| 3. Geometry, Atlas & Slice Math | 8 | 8 (4 + 4) | 0 | None (0 High, 0 Medium) |
| 4. State Machines, History & Security | 10 | 10 (4 + 6) | 0 | None (0 High, 0 Medium) |
| **Total** | **46** | **46 (19 + 27)** | **0** | **0 High, 0 Medium** |

### High-Severity Counterexamples (All 14 Fixed & Proven)
1. **`INV-P11` [FIXED] (`src/skin-zip-repair.ts:213-234`)**: `normalizeArchive` previously read ZIP64 extra-field values without checking `content + size <= end`; now bounds-checked across `zip64Values` and all central/local header repair loops.
2. **`INV-P14` [FIXED] (`src/skin.ts:155-182, 229, 252-261, 437-505`)**: `rawPath` now verifies round-trip `canonicalPath(candidate) === path` across single/dual/BDA/SXI layouts, and `rawToCanonical` is maintained 1-to-1 with `canonicalToRaw` across `setBytes`/`delete`.
3. **`INV-P12` [FIXED] (`src/skin-zip.ts:671-683`, `src/skin-file-index.ts:36-53`)**: Both `unpackArchiveSync` (rethrowing without `Unzip` fallback) and `indexSkinFiles` lazy `read()` now verify `crc32(data) === expectedCrc`.
4. **`INV-P08` [FIXED] (`src/ini.ts:168-194, 324-326, 508-514`)**: `IniDocument.set()` and `appendSection()` validate values, keys, and section headers atomically before `detach()`, throwing `RangeError` on CR/LF injection, `=`, comment prefixes, or malformed sections.
5. **`INV-P09` & `INV-P10` [FIXED] (`src/xml-plist.ts:15-150`)**: Single-pass `decodeEntities` decodes named/decimal/hex entities without double-unescaping and rejects invalid/surrogate/zero code points cleanly; `<true></true>`/`<false></false>` consume closing tags; `<dict>` defines own properties via `Object.defineProperty`; recursion depth is capped at `MAX_PLIST_DEPTH = 256`.
6. **`INV-C07` & `INV-C08` [FIXED] (`src/png-codec.ts:510-521, 611-658`)**: `resizeImage` validates positive integer source/target dimensions, `MAX_PIXELS`, and buffer length; `axis` and `nineSliceImage` clamp `inner` to `[0, sw]`/`[0, sh]` and guarantee monotonic slices and in-bounds writes.
7. **`INV-C09` [FIXED] (`src/bda-encode.ts:69-72`, `src/bda-decode.ts:24`, `src/bda.ts:295-326`)**: `encodeVarint` rejects non-finite/unsafe integers and encodes negatives as 64-bit two's complement paired with `BigInt.asIntN(64, big)` in `readProtoVarint`; `bdaStyleID`/`bdaStyleRef` bijectively encode `key >= 1_000_000` at `>= 10_000_000` while preserving `[1_000_000..3_999_999]`.
8. **`INV-C12` [FIXED] (`src/palm/palm-vfs.ts:66-95`)**: `comparePalmDirectoryNames` and `comparePalmDirectoryPaths` break prefix ties by length, restoring strict weak ordering while preserving APFS directory order.
9. **`INV-S05` [FIXED] (`src/gesture-history.ts:4-21`)**: `compactGestureChanges` tracks `lastByPath` per path, folding consecutive same-kind edits while appending new entries across `text`↔`bytes` switches so forward/undo replay is exact.
10. **`INV-S06` [FIXED] (`src/skin-zip.ts:426-436`)**: `safePath` rejects ASCII control characters (`[\x00-\x1f\x7f]`), `.`/`..` segments (including whitespace-padded variants), and Windows trailing space/dot segments.
11. **`INV-S07` [FIXED] (`src/operations.ts:2-11`)**: `operationLogText` broadens leading path delimiters (including `:`, `,`, `;`, `[`, `{`, `<`, `` ` ``, `@`, full-width punctuation) and optional `\\?\` prefixes without breaking `[origin]/...` URLs.
12. **`INV-S09` [FIXED] (`src/image-rename.ts:8-51, 114-121`)**: `renameIniReferences` rewrites matching INI/CSS `key=value` lines in place (preserving line endings, whitespace, comments, and section gating), updating every matching duplicate declaration without touching unrelated earlier entries.

---

## Subsystem 1: Parsers & Serializers

### INV-P01 — Lossless INI Parse/Serialize Identity **[PROVEN]**
- **Location**: `src/ini.ts:16-18, 68-99, 301-303`
- **Formal Statement**: $\forall s \in \Sigma^*,\ \forall m \in \{\text{"first"}, \text{"last"}\}:\ \text{IniDocument.parse}(s, m).\text{toString}() = s$.
- **Preconditions**: None (total over all JS strings).
- **Proof**:
  1. `splitLines(s)` (`src/ini.ts:17`) executes `s.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) ?? []`.
  2. If $s = \varepsilon$, `.match` returns `[""]`, `.filter(Boolean)` yields `[]`, `lines = []`, and `lines.map(l => l.raw).join("") = ""`.
  3. If $|s| > 0$, let $i_0 = 0$. At each position $i_k < |s|$, the regex matches the maximal prefix $u_k \in (\Sigma \setminus \{\text{CR},\text{LF}\})^*$ followed greedily by `\r\n`, `\n`, `\r`, or end-of-string `$`. Because either $|u_k| > 0$ or $s[i_k] \in \{\text{CR},\text{LF}\}$ (consuming 1 or 2 chars), each step consumes $c_k \ge 1$ characters until $i_m = |s|$ (where the final empty match at `$` is discarded by `.filter(Boolean)`). Hence $s = \text{raw}_0 \cdot \text{raw}_1 \cdots \text{raw}_{m-1}$.
  4. In `IniDocument.parse` (`src/ini.ts:72-95`), every constructed `Line` stores its unmodified `raw` substring (`{ raw, ... }`). On cache hit (`src/ini.ts:69-70`), `cloneLines` shallow-copies each `Line` preserving `raw`.
  5. `toString()` (`src/ini.ts:302`) evaluates `this.lines.map(l => l.raw).join("") = s`. $\blacksquare$

### INV-P02 — Contiguous Collision-Free Section Renumbering **[PROVEN]**
- **Location**: `src/ini.ts:246-268`
- **Formal Statement**: For any `IniDocument` $D$, regex-literal `prefix`, and `order` $\in \{\text{"index"}, \text{"file"}\}$, letting $S = \{s \in D.\text{sections}() \mid s \text{ matches } \texttt{new RegExp(\`\textasciicircum\$\{prefix\}(\textbackslash\textbackslash d+)\$\`, order === "file" ? "i" : "")}\}$ (case-sensitive for `order = "index"`, case-insensitive `/i` for `order = "file"`) with $k = |S| > 0$:
  1. After `D.renumberSections(prefix, order)`, the set of renamed/matching sections is $\{\text{prefix}(b + j) \mid 0 \le j < k\}$ where $b = 1$ if `order="file"` else $\min(1, \min_{s \in S} \text{idx}(s))$.
  2. Simultaneous swaps (e.g., `[KEY2]` and `[KEY1]`) never collide or clobber each other.
- **Preconditions**: `prefix` contains no RegExp metacharacters; `sections()` deduplicates section names so duplicate headers of the same section rename identically.
- **Caller Check**: All call sites pass literal prefixes (`"KEY"`, `"IMG"`, `"STYLE"`).
- **Proof**:
  1. `this.sections()` (`src/ini.ts:178-187`) deduplicates headers via `new Set(...)`, so every $s \in S$ appears once in `numbered` (`src/ini.ts:248-251`).
  2. When `order="index"`, `numbered` is sorted by numeric `index`; `start = Math.min(1, numbered[0].index)` equals $0$ iff index $0$ exists, else $1$. When `order="file"`, `start = 1`.
  3. The target sequence $t_j = \text{prefix} \cdot (\text{start} + j)$ for $0 \le j < k$ is strictly increasing and therefore injective; `renamed` (`src/ini.ts:254-258`) stores the simultaneous substitution map $s_j \mapsto t_j$ for all $s_j \ne t_j$.
  4. The rewrite loop (`src/ini.ts:261-266`) inspects each line's *original* `line.section` against the immutable `renamed` map exactly once, replacing `[line.section]` with `[next]` and setting `line.section = next`. Because no line is visited twice, cyclic permutations (e.g., `KEY1 ↔ KEY2`) execute as a true simultaneous substitution without collision. $\blacksquare$

### INV-P03 — IEEE CRC-32 & Byte-Deterministic ZIP Consistency **[PROVEN]**
- **Location**: `src/zip-write.ts:8-69`, `src/skin-zip.ts:303-346`
- **Formal Statement**:
  1. `crc32(bytes)` computes the exact IEEE 802.3 CRC-32 (reflected polynomial `0xEDB88320`, initial `0xFFFFFFFF`, final XOR `0xFFFFFFFF`).
  2. For any `files` map with $n \le 65535$ entries, UTF-8 names $< 65536$ bytes, and total archive size $< 2^{32}$ bytes, `zipArchiveAsync(files)` is byte-deterministic across calls and produces a valid ZIP archive where every local header, central header, offset, CRC, and EOCD field agree and unpack losslessly via `parseZip` and `fflate.unzipSync`.
- **Preconditions**: $n \le 65535$, entry names $< 65536$ UTF-8 bytes, archive $< 4\text{ GiB}$ (enforced by `MAX_FILES = 5000` and `MAX_ARCHIVE_BYTES = 64 MiB` in `SkinArchive`).
- **Proof**:
  1. `crc32Table` (`src/zip-write.ts:8-16`) computes the 8-step reflected division table for `0xEDB88320`; `crc32` (`src/zip-write.ts:18-22`) applies the standard Sarwate byte-at-a-time recurrence `(crc >>> 8) ^ table[(crc ^ b) & 0xff]` with `0xffffffff` pre/post-conditioning and `>>> 0` unsigned coercion.
  2. `zipLocalHeader` / `zipCentralHeader` (`src/zip-write.ts:25-61`) hardcode `ZIP_UTF8_FLAG = 0x800`, `ZIP_VERSION = 20`, `ZIP_DOS_TIME = 0`, `ZIP_DOS_DATE = 33` (1980-01-01) — zero wall-clock or random inputs — and `deflateSync(data, { level: 6 })` is deterministic, ensuring byte-identical output.
  3. By induction over entry index $i = 0 \dots n-1$ (`src/skin-zip.ts:314-329`), `offset` before entry $i$ equals $\sum_{j < i} (\text{local}_j.\text{length} + \text{payload}_j.\text{length})$, which is written to central header field `+42`. After the loop, `offset` equals the exact start of the central directory, written to EOCD `+16`; `centralSize = sum(c.length)` is written to EOCD `+12`; `names.length` is written to EOCD `+8` and `+10`. Concatenating `[...chunks, ...centrals, end]` places every structure at its declared offset. $\blacksquare$

### INV-P04 — UTF-8 BOM Preservation on `SkinArchive.setText` **[PROVEN]**
- **Location**: `src/skin.ts:409-413, 421-425`
- **Formal Statement**: For any valid UTF-8 file $p$ in `SkinArchive`:
  - `getText(p)` strips a leading UTF-8 BOM (`0xEF 0xBB 0xBF`).
  - `setText(p, t)` writes a leading UTF-8 BOM iff the previous bytes of $p$ began with `0xEF 0xBB 0xBF` (or `t` itself starts with `\uFEFF`).
- **Proof**:
  1. `getText(p)` calls `fflate.strFromU8(bytes)` (`src/skin.ts:412`), which delegates to `TextDecoder("utf-8")` (default `ignoreBOM: false`), stripping the leading `0xEF 0xBB 0xBF`.
  2. `setText(p, t)` (`src/skin.ts:421-425`) inspects `current = this.getBytes(p)` and sets `marked = current?.[0] === 0xef && current[1] === 0xbb && current[2] === 0xbf && !t.startsWith("\uFEFF")`.
  3. `strToU8(marked ? "\uFEFF" + t : t)` emits `0xEF 0xBB 0xBF` at bytes `0..2` iff `marked` or `t.startsWith("\uFEFF")`. Hence a BOM-bearing file retains its BOM after `setText(p, getText(p) + ...)` and a non-BOM file never acquires one. $\blacksquare$

### INV-P05 — Idempotence & UTF-8 Validity of `withoutTextNoise` **[PROVEN]**
- **Location**: `src/skin-text.ts:6-14`
- **Formal Statement**: Whenever `withoutTextNoise(bytes)` returns `out !== undefined`:
  1. `out` is strictly valid UTF-8;
  2. `out.length === 0 || out[out.length - 1] !== 0`;
  3. `withoutTextNoise(out) === undefined` (idempotent).
- **Proof**:
  1. Line 8 trims all trailing `0x00` bytes, so `end === 0 || bytes[end - 1] !== 0`, establishing (2).
  2. Line 12 executes `strictUtf8.decode(body)` with `{ fatal: true }` and returns `undefined` on exception, establishing (1).
  3. In UTF-8, bytes `0xFF` and `0xFE` never appear anywhere in any valid UTF-8 byte sequence. Therefore `out` cannot satisfy `out[0] === 0xff && out[1] === 0xfe`. Combined with (2), on a second call `start === 0 && end === out.length`, hitting line 10 and returning `undefined`, establishing (3). $\blacksquare$

---

### INV-P06 — Asymmetric `IniDocument.remove` Postcondition **[FIXED & PROVEN — Medium]**
- **Location**: `src/ini.ts`
- **Invariant Claimed**: If `doc.remove(section, key)` returns `true`, then `doc.get(section, key) === undefined`.
- **Counterexample**:
  ```js
  const doc = IniDocument.parse("[S]\nK=1\nK=2\n", "first")
  doc.remove("S", "K") // => true
  doc.get("S", "K")    // => "2" (expected undefined)
  ```
- **Root Cause**: Line 151–153 filters all matching lines when `duplicateKeys === "last"`, but only splices the single first matching line when `duplicateKeys === "first"`.
- **Suggested Fix**: Filter all lines matching `candidate.section === section && candidate.key === key` in both modes (or expose an explicit `removeAll`).
- **[FIXED]**: `IniDocument.remove()` now deletes every matching `(section, key)` line in both `"first"` and `"last"` modes while maintaining the section-keyed index in sync (`src/ini.ts`), guaranteeing `doc.remove(s, k) === true => doc.get(s, k) === undefined`.

### INV-P07 — Cross-Section/Key Index Isolation in `IniDocument` **[FIXED & PROVEN — Medium]**
- **Location**: `src/ini.ts`
- **Invariant Claimed**: Distinct `(section, key)` pairs map to distinct entries in `IniDocument.index`.
- **Counterexample**:
  ```js
  const doc = IniDocument.parse("[A]\nB\0C=1\n[A\0B]\nC=2\n")
  doc.get("A\0B", "C") // => "1" (expected "2")
  ```
- **Root Cause**: `entryId(section, key) = `${section}\0${key}`` is non-injective when section or key contains NUL (`\0`).
- **Suggested Fix**: Use a two-level `Map<string, Map<string, Line>>` keyed first by `section`, then by `key`.
- **[FIXED]**: Replaced flat `${section}\0${key}` index strings with a collision-free two-level per-section `Map<string, Map<string, ...>>` index while preserving copy-on-write caching (`src/ini.ts`).

### INV-P08 — INI `set()` Re-Parse Round-Trip Integrity **[FIXED & PROVEN — High]**
- **Location**: `src/ini.ts:168-194, 323-326, 508-514`
- **Invariant Claimed**: After `doc.set(s, k, v)`, `IniDocument.parse(doc.toString()).get(s, k) === v` and no unrelated keys/sections are created.
- **Counterexample**:
  ```js
  const doc = IniDocument.parse("[S]\nA=1\n")
  doc.set("S", "A", "1\nB=2")
  const r = IniDocument.parse(doc.toString())
  // r.get("S", "A") === "1", r.get("S", "B") === "2" (key injection!)
  ```
- **Root Cause**: `set()` interpolates `value` verbatim into `line.raw` without rejecting or escaping `\r`/`\n`. Similarly `appendSection` does not reject `]`/`\n` in section names or `=`/`\n` in keys.
- **Suggested Fix**: Reject or strip `\r`/`\n` in `set()` values (and `=`/`\r`/`\n` in keys, `]`/`\r`/`\n` in section names).
- **[FIXED]**: Added `assertValidIniValue`, `assertValidIniKey`, and `assertValidIniSection` (`src/ini.ts:168-194`), invoked atomically before `detach()` in `IniDocument.set()` (`src/ini.ts:324-326`) and `IniDocument.appendSection()` (`src/ini.ts:508-514`), throwing `RangeError` on CR/LF, `=`, leading/trailing whitespace, comment prefixes, or malformed section headers.

### INV-P09 — Total Non-Throwing XML Plist Parser & Entity Completeness **[FIXED & PROVEN — High]**
- **Location**: `src/xml-plist.ts:15-44, 46-47, 98-99, 107-110, 121-124, 140-141`
- **Invariant Claimed**: `parseXmlPlist(bytes)` never throws on malformed XML (returning `undefined`) and decodes standard XML character references.
- **Counterexample**:
  ```js
  parseXmlPlist(strToU8("<plist><string>&#999999999;</string></plist>"))
  // Throws uncaught RangeError: Invalid code point 999999999
  parseXmlPlist(strToU8("<plist><string>&#x41;</string></plist>"))
  // Returns "&#x41;" instead of "A"
  ```
- **Root Cause**: Line 21 calls `String.fromCodePoint(Number(code))` without checking `0 <= cp <= 0x10FFFF`, and hex entities `&#x[0-9a-fA-F]+;` are unhandled.
- **Suggested Fix**: Guard `cp >= 0 && cp <= 0x10ffff` (returning match or failing cleanly) and add hex entity decoding `&#x([0-9a-fA-F]+);`.
- **[FIXED]**: Replaced multi-pass entity decoding with single-pass `decodeEntities` (`src/xml-plist.ts:25-44`) supporting named, decimal (`&#...;`), and hex (`&#x...;`/`&#X...;`) entities without double-unescaping, returning `undefined` on out-of-range, zero, or surrogate code points (`0xd800..0xdfff`) without throwing; added `MAX_PLIST_DEPTH = 256` recursion guard (`src/xml-plist.ts:15, 47, 99`).

### INV-P10 — Well-Formed XML Plist Preservation & Prototype Safety **[FIXED & PROVEN — High]**
- **Location**: `src/xml-plist.ts:73-78, 144-149`
- **Invariant Claimed**: Valid XML `<true></true>` parses identically to `<true/>`, and `<dict>` keys are stored as own properties without prototype mutation.
- **Counterexample**:
  ```js
  parseXmlPlist(strToU8("<plist><dict><key>a</key><true></true><key>b</key><string>ok</string></dict></plist>"))
  // => { a: true }  (key "b" silently dropped!)
  const p = parseXmlPlist(strToU8("<plist><dict><key>__proto__</key><dict><key>polluted</key><true/></dict></dict></plist>"))
  // Object.hasOwn(p, "__proto__") === false, p.polluted === true
  ```
- **Root Cause**: Line 51 returns immediately on `tag === "true" || tag === "false"` without checking `selfClosing`; the stray `</true>` is then read by the parent `<dict>` loop as `raw.startsWith("/")` (line 44), terminating the parent early. Line 103 uses `{}` and bracket assignment `result[k] = value`.
- **Suggested Fix**: Consume `</true>`/`</false>` when `!selfClosing`, and construct dict objects with `Object.create(null)` or `Object.defineProperty`.
- **[FIXED]**: Non-self-closing `<true></true>` and `<false></false>` now consume their matching closing tag (`src/xml-plist.ts:73-78`), and `<dict>` entries are assigned via `Object.defineProperty` (`src/xml-plist.ts:144-149`) so `__proto__` becomes a safe own enumerable property without mutating the prototype chain.

### INV-P11 — Bounds-Safe ZIP64 Extra Field Parsing in `normalizeArchive` **[FIXED & PROVEN — High]**
- **Location**: `src/skin-zip-repair.ts:16-45, 47-110, 112-157, 159-284`
- **Invariant Claimed**: `normalizeArchive(bytes)` safely tolerates malformed/corrupted ZIP structures without throwing out-of-bounds `RangeError`.
- **Counterexample**: A valid 1-file ZIP with central-directory `uncompressedSize = 0xFFFFFFFF`, `extraLength = 4`, and extra field `[0x01, 0x00, 0xFF, 0xFF]` (`id = 1`, declared `size = 65535`). `normalizeArchive(patched)` throws uncaught `RangeError: Offset is outside the bounds of the DataView` at `src/skin-zip-repair.ts:208`.
- **Root Cause**: Line 207 loops `cursor + 8 <= content + size` without checking `content + size <= end` (unlike `parseZip` at `src/skin-zip.ts:190` which guards `extraOffset + headerSize > extraEnd`).
- **Suggested Fix**: Add `if (content + size > end) break` before reading `data.getUint32` in `zip64Values`.
- **[FIXED]**: Clamped `end = Math.min(extra + extraLength, endOffset)` and guarded `if (content + size > end) break` in `zip64Values` (`src/skin-zip-repair.ts:213-234`), and added entry/offset bounds checks across `scanLocalHeaders`, `rebuildCentralDirectory`, `clearDecoyCentralEncryption`, and `normalizeArchive` (`src/skin-zip-repair.ts:21-24, 53-54, 121-125, 165-275`).

### INV-P12 — ZIP Payload CRC-32 Integrity Verification **[FIXED & PROVEN — High]**
- **Location**: `src/skin-zip.ts:671-683`, `src/skin-file-index.ts:36-53`
- **Invariant Claimed**: Unpacking a ZIP via `SkinArchive.open` or `indexSkinFiles` rejects entries whose payload bytes do not match their declared CRC-32.
- **Counterexample**: Flip `'h'` (`0x68`) to `'X'` (`0x58`) in a stored (`method=0`) entry `"res/a.txt"` containing `"hello"` without updating CRC-32. Both `SkinArchive.open(bad).getText("res/a.txt")` and `indexSkinFiles(bad).files.get("res/a.txt").read()` return `"Xello"` with no error.
- **Root Cause**: `indexSkinFiles` only compares local-header CRC against central-directory CRC (`skin-file-index.ts:38`), and neither `indexSkinFiles.read()` nor `unpackArchiveSync` ever computes `crc32(data)`.
- **Suggested Fix**: Compute `crc32(data)` after inflating/slicing and compare against the header CRC-32 (skipping only when known broken-packer decoy flags apply, or warning explicitly).
- **[FIXED]**: `unpackArchiveSync` now verifies `crc32(data) === expectedCrc` (skipping only data-descriptor entries with zeroed CRC) and rethrows CRC failures without falling back to `Unzip` (`src/skin-zip.ts:671-683`); `indexSkinFiles` lazy `read()` likewise verifies `crc32(data) === expectedCrc` (`src/skin-file-index.ts:36, 51`).

### INV-P13 — Sync vs Async `SkinArchive` Open Equivalence **[FIXED & PROVEN — Medium]**
- **Location**: `src/skin-zip.ts:675-682, 731-736`
- **Invariant Claimed**: `SkinArchive.open(bytes)` and `await SkinArchive.openAsync(bytes)` extract the same set of files for any archive.
- **Counterexample**: Set EOCD `diskEntries = 0, totalEntries = 0` on a valid 2-file ZIP. `SkinArchive.open(forged).names()` returns `[]`, whereas `(await SkinArchive.openAsync(forged)).names()` returns `['Info.txt', 'light/skin/port/gen.ini']`.
- **Root Cause**: In `unpackArchiveSync` (`src/skin-zip.ts:655-678`), `parseZip` succeeds with `entries = []` and returns `{}` immediately without falling back to local-header streaming; in `unpackArchive` (`src/skin-zip.ts:791`), `Object.keys(unpacked).length === 0` triggers fallback to `unzipWithProgress`.
- **Suggested Fix**: In `unpackArchiveSync`, fall through to the streaming `Unzip` fallback when `zip.entries.length === 0` and `bytes.length > 22`.
- **[FIXED]**: `unpackArchiveSync` (`src/skin-zip.ts:679, 734`) now returns early only when `zip.entries.length > 0 || input.length <= 22`, otherwise falling through to streaming local-header extraction while preserving legitimate empty ZIPs and CRC-32 validation.

### INV-P14 — `SkinArchive` Canonical-to-Raw Injectivity & `names() ⇔ hasFile()` Coherence **[FIXED & PROVEN — High]**
- **Location**: `src/skin.ts:155-182, 229, 252-261, 437-505`
- **Invariant Claimed**: (a) Distinct canonical paths map to distinct raw archive paths; (b) $\forall p,\ p \in \text{archive.names}() \iff \text{archive.hasFile}(p)$.
- **Counterexample**:
  ```js
  const arch = SkinArchive.open(bdsSingleZip, "bds") // has Info.txt and port/gen.ini
  arch.setBytes("light/skin/Info.txt", strToU8("Name=Clobbered\n"))
  arch.getText("Info.txt")          // => "Name=Clobbered\n" (root Info.txt overwritten!)
  arch.delete("light/skin/Info.txt")
  arch.names().includes("Info.txt") // => true
  arch.hasFile("Info.txt")          // => false
  arch.getText("Info.txt")          // => throws "文件不存在：Info.txt"
  ```
- **Root Cause**: In `bds-single`, `canonicalPath("Info.txt") = "Info.txt"`, while `rawPath("light/skin/Info.txt") = "Info.txt"`. Writing `"light/skin/Info.txt"` aliases two canonical keys to the same raw key `"Info.txt"` in `this.files`; deleting one removes the raw entry while leaving the other dangling in `canonicalToRaw`.
- **Suggested Fix**: Ensure `rawPath` never collides with an existing raw entry owned by a different canonical path (e.g., reject or map `light/skin/Info.txt` to a distinct raw path / normalize to `"Info.txt"`).
- **[FIXED]**: `rawPath` now verifies `canonicalPath(candidate, layout, bdaRoots) === path` across single/dual/BDA/SXI layouts (`src/skin.ts:155-182`) so `light/skin/Info.txt` never aliases root `Info.txt`; `rawToCanonical` (`src/skin.ts:229, 252-261`) is maintained 1-to-1 with `canonicalToRaw` across `setBytes` and `delete` (`src/skin.ts:437-505`), preventing collisions and preserving `names() ⇔ hasFile()`.

---

## Subsystem 2: Binary Codecs & Format Converters

### INV-C01 — Exact Lossless PNG RGBA Round-Trip **[PROVEN]**
- **Location**: `src/png-codec.ts:38-64, 66-170, 182-249`
- **Formal Statement**: For every `img = { width, height, data }` with `width, height ∈ ℤ⁺`, `width * height ≤ 4096²`, and `data.length === 4 * width * height`, `decodePng(encodePng(img))` equals `img` byte-for-byte.
- **Proof**:
  1. `encodePng` partitions pixels into two cases by unique RGBA count $U = |\text{colors}|$:
     - **Case 1 ($U \le 256$, `indexed = true`)**: `colors` builds a bijection from distinct 32-bit RGBA words `pixels.getUint32(4p)` to indices `0..U-1`. `palette[3i..3i+2] = [R,G,B]`, `alpha[i] = A`, `samples[p] = colors.get(word)`. IHDR sets `depth=8, colorType=3, interlace=0`, emitting `PLTE` and `tRNS` of lengths `3U` and `U`.
     - **Case 2 ($U > 256$, `indexed = false`)**: `samples = data`, `bpp = 4`, IHDR sets `depth=8, colorType=6, interlace=0`.
  2. For each scanline $y \in [0, h-1]$ and byte $x \in [0, \text{stride}-1]$, `encodePng` selects filter $f_y \in \{1, 2, 4\}$ (Sub/Up/Paeth) and stores $\text{raw}[y, x] = (\text{samples}[y, x] - P_{f_y}(\text{left}, \text{top}, \text{topLeft})) \bmod 256$.
  3. `zlibSync` / `unzlibSync` is lossless, and `expectedRaw = (stride + 1) * height` matches `raw.length` exactly.
  4. By strong induction on $(y, x)$ in lexicographic order in `unfilter` (`src/png-codec.ts:42-62`), prior reconstructed bytes `left`, `up`, `upLeft` equal `samples`, so `predictor` equals $P_{f_y}$ identically, and `(raw[y,x] + predictor) & 0xff = samples[y,x]`.
  5. In `writePixel` (`src/png-codec.ts:125-145`): for `colorType=3`, `v0 < U` indexes `palette` and `transparency` directly (no `??` fallback triggered); for `colorType=6, depth=8`, `to8(v) = v`. Thus every RGBA byte is recovered identically. $\blacksquare$

### INV-C02 — GIF Transparency Separation & Bounded Cumulative Timing Error **[PROVEN]**
- **Location**: `src/gif-encode.ts:10-12, 84-115, 267-272`
- **Formal Statement**:
  1. **Transparency Separation**: `mapFrameToIndices` maps pixel $p$ to `TRANSPARENT_INDEX = 255` iff `data[4p+3] < 16`, and to `[0, 254]` iff `data[4p+3] >= 16`.
  2. **Bounded Timing Drift**: For any sequence of frames with finite `delayMs` $\in [20, 655345]$, the cumulative timing error after $k$ frames satisfies $|E_k - T_k| \le 0.5$ centiseconds ($\le 5\text{ ms}$) for all $k \ge 0$, where $T_k = \sum_{i=1}^k d_i/10$ and $E_k = \sum_{i=1}^k c_i$.
- **Proof**:
  1. `MAX_COLORS = 255` (`src/gif-encode.ts:11`), `quantizePalette` returns `colorCount <= 255`, and `encodeAnimatedGif` sets `searchColors = Math.max(1, colorCount) <= 255`. In `mapFrameToIndices` (`src/gif-encode.ts:88-112`), `data[i+3] < 16` assigns `255` and `continue`s; otherwise the loop runs `c = 0..searchColors - 1 <= 254`, so `matched ∈ [0, 254]`.
  2. **Induction on $k$**: Base $k = 0$: $T_0 = E_0 = 0 \implies |E_0 - T_0| = 0 \le 0.5$.
     Inductive step: Assume $|E_k - T_k| \le 0.5$. Let $\delta = d_{k+1}/10 \in [2, 65534.5]$ and $T_{k+1} = T_k + \delta$. Then
     $$T_{k+1} - E_k = (T_k - E_k) + \delta \in [-0.5 + 2,\ 0.5 + 65534.5] = [1.5,\ 65535.0].$$
     Because JS `Math.round(x) = Math.floor(x + 0.5)`, for any $u \ge 1.5$ and integer $E_k$, $\text{round}(E_k + u) - E_k = \text{round}(u) \ge 2$, and for $u \le 65535.0$, $\text{round}(u) \le 65535$. Thus neither clamp (`Math.max(2, ...)` nor `Math.min(65535, ...)`) triggers, so $c_{k+1} = \text{round}(T_{k+1}) - E_k$, giving $E_{k+1} = \text{round}(T_{k+1})$, and hence $|E_{k+1} - T_{k+1}| \le 0.5$. $\blacksquare$

### INV-C03 — WAV Decoder Finiteness, Range, & Memory Bound **[PROVEN]**
- **Location**: `src/wav.ts:2-57`
- **Formal Statement**: Every call `decodeWav(bytes)` that returns normally satisfies:
  - $1 \le \text{channels} \le 32$, $1 \le \text{sampleRate} \le 384000$;
  - $\text{samplesDecoded} \cdot \text{channels} \cdot 4 \le 256\text{ MiB}$;
  - Every sample $s$ in `channelData[c][f]` satisfies `Number.isFinite(s)` and $-1 \le s \le 1$.
- **Proof**: Direct consequence of guards at lines 36 (`channels > 0 && channels <= 32 && sampleRate > 0 && sampleRate <= 384000`), 40 (`samplesDecoded * channels * 4 > 256 * 1024 * 1024`), 52 (`if (!Number.isFinite(value)) throw`), and 53 (`Math.max(-1, Math.min(1, value))`). Chunk loop progress is strictly monotonic (`offset = start + size + (size & 1) >= offset + 8`), guaranteeing termination in $\le \lfloor \text{bytes.length}/8 \rfloor$ iterations. $\blacksquare$

### INV-C04 — Encrypted SSF Container Non-Overlapping Bounds & Caps **[PROVEN]**
- **Location**: `src/ssf/ssf-container.ts:35-89`
- **Formal Statement**: Every map returned by `unpackSkinContainer(bytes)` has $|\text{files}| \le 5000$, case-insensitive unique paths, and every file payload is a disjoint subslice of `raw` with total size $\le \text{raw.length} \le 256\text{ MiB}$.
- **Proof**:
  1. Line 54 caps input at `MAX_ARCHIVE_BYTES` (64 MiB); line 60 caps `declared <= MAX_UNPACKED_BYTES` (256 MiB); `inflate` (`lines 35-50`) aborts if decompressed bytes exceed or fall short of `declared`.
  2. Line 66 guarantees `tableBytes / 4 <= MAX_FILES` and `8 + tableBytes <= raw.length`.
  3. Let $e_0 = 8 + \text{tableBytes}$. At iteration $i$, line 76 requires $\text{offset}_i \ge e_i$, line 79 requires $\text{nameBytes}_i \ge 2$ so $\text{body}_i = \text{offset}_i + 8 + \text{nameBytes}_i > \text{offset}_i$, and line 81–82 sets $e_{i+1} = \text{body}_i + \text{size}_i \le \text{raw.length}$. Therefore the slices $[\text{offset}_i, e_{i+1})$ are pairwise disjoint and contained in $[e_0, \text{raw.length}]$, so $\sum_i \text{size}_i \le \text{raw.length} \le 256\text{ MiB}$.
  4. Lines 84–85 reject any path whose `.toLowerCase()` is already in `seen`. $\blacksquare$

### INV-C05 — Conditional Bijection of `bdaStyleID` / `bdaStyleRef` **[PROVEN]**
- **Location**: `src/bda.ts:295-308`, `src/bda-convert.ts:16`
- **Formal Statement**: Restricted to $D = \{\text{"image"}, \text{"color"}, \text{"text"}\} \times ([0, 999999] \cap \mathbb{Z})$, `bdaStyleID` and `bdaStyleRef` are mutual inverses mapping $D$ bijectively onto $[1000000, 3999999] \cap \mathbb{Z}$, disjoint from `SOUND_STYLE_BASE = 4_000_000`.
- **Proof**: `STYLE_BASE` assigns bases $10^6, 2\cdot 10^6, 3\cdot 10^6$. For $k \in [0, 10^6 - 1]$, the three intervals $[10^6, 2\cdot 10^6 - 1]$, $[2\cdot 10^6, 3\cdot 10^6 - 1]$, $[3\cdot 10^6, 4\cdot 10^6 - 1]$ are pairwise disjoint and strictly below $4\cdot 10^6$. Thus for any $v = \text{BASE}[t] + k$, exactly one $t' \in \{\text{image}, \text{color}, \text{text}\}$ satisfies $0 \le v - \text{BASE}[t'] < 10^6$, namely $t' = t$ with key $k$. (Precondition tightness proved by `INV-C09`.) $\blacksquare$

### INV-C06 — Screenshot Diff Identity & Symmetry (`w, h ≥ 12`) **[PROVEN]**
- **Location**: `src/xunfei/xunfei-diff.ts:69-242`
- **Formal Statement**: For equal-dimension RGBA images $A, B$ with $w \ge 12, h \ge 12$:
  1. `compareScreenshots(A, A)` returns `diffPixelCount = 0, mse = 0, similarity = 100, ssim = 1, hotspots = []`.
  2. `compareScreenshots(A, B)` and `compareScreenshots(B, A)` return identical `(diffPixelCount, mse, similarity, ssim)`.
- **Proof**:
  1. When $A = B$, `rDiff = gDiff = bDiff = alphaDiff = 0` for every pixel, so `diffPixelCount = 0`, `mse = 0`, `similarity = 100`, `diffMask ≡ 0` (hence `hotspots = []`). In `calculateSSIMLocal`, `mean1 = mean2`, `var1 = var2 = covar`, so numerator and denominator are identical and positive (`C1, C2 > 0`), yielding local SSIM $= 1$ on every window and mean `ssim = 1`.
  2. `Math.abs(a - b)`, `diff * diff`, `mean1 * mean2`, `mean1² + mean2²`, `var1 + var2`, and `covar = E[(X-μ_X)(Y-μ_Y)]` are all symmetric functions of `(data1, data2)`. $\blacksquare$

---

### INV-C07 — Termination of `resizeImage` on Degenerate Dimensions **[FIXED & PROVEN — High]**
- **Location**: `src/png-codec.ts:510-521`
- **Invariant Claimed**: `resizeImage(image, width, height)` either returns a resized image or throws a validation error — never infinite recursion.
- **Counterexample**:
  ```js
  resizeImage({ width: 2, height: 2, data: new Uint8Array(16) }, 0, 0)
  // Throws RangeError: Maximum call stack size exceeded
  ```
- **Root Cause**: Line 274 checks `image.width > width * 2 && image.height > height * 2` and recurses with `Math.round(image.width / 2)`. When `width = 0, height = 0`, `image` shrinks to `1×1`, where `1 > 0` stays true and `Math.round(1 / 2) === 1`, looping infinitely.
- **Suggested Fix**: Validate `Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0` at entry to `resizeImage`.
- **[FIXED]**: `resizeImage` (`src/png-codec.ts:510-516`) now validates positive integer target (`width`, `height`, `width * height <= MAX_PIXELS`) and source (`image.width`, `image.height`, `image.data.length >= image.width * image.height * 4`), throwing `Error("PNG 尺寸无效")` instead of recursing infinitely.

### INV-C08 — Nine-Slice Buffer Bounds & Monotonicity **[FIXED & PROVEN — High]**
- **Location**: `src/png-codec.ts:611-658`
- **Invariant Claimed**: `nineSliceImage(image, source, inner, width, height)` produces valid monotonic 9-slice bands without out-of-bounds buffer writes.
- **Counterexample**:
  ```js
  nineSliceImage({ width: 10, height: 10, data: new Uint8Array(400) }, [0, 0, 10, 10], [2, 2, 12, 6], 20, 20)
  // Throws RangeError: offset is out of bounds
  ```
- **Root Cause**: `xs = [0, 2, 14, 10]` makes `trailing = sw - xs[2] = -4`. In `axis(20, 2, -4)`, `size - trailing * scale = 24 > 20`, producing non-monotonic `dx = [0, 2, 24, 20]`, so `targetWidth = 22` overflows `data` during `data.set(...)` on line 363.
- **Suggested Fix**: Clamp `inner` to `source` before computing `xs`/`ys` (`ix' = clamp(ix, x, x+sw)`, `ix2' = clamp(ix+iw, ix', x+sw)`).
- **[FIXED]**: `axis` (`src/png-codec.ts:611-619`) clamps `leading`/`trailing >= 0` and guarantees monotonic `[0, first, second, size]`; `nineSliceImage` (`src/png-codec.ts:621-658`) validates target dimensions and `MAX_PIXELS`, guards non-finite or non-positive source bounds, and clamps `left`/`right` into `[0, sw]` and `top`/`bottom` into `[0, sh]` so all slice writes stay in bounds.

### INV-C09 — BDA Varint Sign Preservation & Style ID Disjointness **[FIXED & PROVEN — High]**
- **Location**: `src/bda-encode.ts:69-72`, `src/bda-decode.ts:24`, `src/bda.ts:295-326`
- **Invariant Claimed**: (a) `encodeVarint(v)` preserves the sign/value of integer `v`; (b) `bdaStyleID` maps distinct `(type, key)` pairs to distinct IDs.
- **Counterexample**:
  ```js
  rawFields(new Uint8Array([0x08, ...encodeVarint(-2147483649)]))[0].varint // => +2147483647!
  bdaStyleRef(bdaStyleID({ type: "image", key: 1_000_005 }))               // => { type: "color", key: 5 }!
  ```
- **Root Cause**: `encodeVarint` coerces negative values with `value | 0` (wrapping 32-bit signed integers), and `bdaStyleID` adds `STYLE_BASE[type] + key` without checking `0 <= key < 1_000_000` (and `decodeBdaAppearance` does not bound keys).
- **Suggested Fix**: Use `BigInt.asUintN(64, BigInt(Math.trunc(value)))` for negative values (rejecting non-finite/out-of-int64 inputs), and validate `0 <= key < 1_000_000` (or allocate non-overlapping IDs dynamically).
- **[FIXED]**: `encodeVarint` (`src/bda-encode.ts:69-72`) rejects non-finite/unsafe integers with `RangeError` and encodes negative values via `BigInt.asUintN(64, BigInt(int))`, paired with `BigInt.asIntN(64, big)` in `readProtoVarint` (`src/bda-decode.ts:24`). `bdaStyleID`/`bdaStyleRef` (`src/bda.ts:295-326`) preserve `[1_000_000..3_999_999]` for `key ∈ [0, 999_999]` (disjoint from `SOUND_STYLE_BASE = 4_000_000`), bijectively encode `key >= 1_000_000` at `>= 10_000_000` via stride-3 residue encoding, and reject invalid keys with `RangeError`.

### INV-C10 — GIF Palette Coverage on Sparse Canvases **[FIXED & PROVEN — Medium]**
- **Location**: `src/gif-encode.ts:45-68`
- **Invariant Claimed**: Any opaque color present in a frame is represented (within quantization tolerance) in the encoded GIF palette.
- **Counterexample**: On a `256×256` transparent canvas with a single bright red pixel `(255, 0, 0, 255)` at pixel index 1, `encodeAnimatedGif` produces a GIF whose decoded pixel at index 1 is `(0, 0, 0, 255)` (pure black).
- **Root Cause**: Line 21 sets `step = Math.max(1, Math.floor((width * height) / 16384)) = 4`, sampling only `i ≡ 0 (mod 4)`. Pixels at non-zero residues are never observed, leaving `counts` empty and `palette` all zeros.
- **Suggested Fix**: If subsampled `counts.size === 0` (or below a small threshold), perform a fallback full scan (`step = 1`).
- **[FIXED]**: `quantizePalette` (`src/gif-encode.ts:48-66`) tracks whether coarse subsampling ran and performs a full `step = 1` pass whenever `unique === 0 && coarse`, ensuring sparse opaque pixels are never dropped while keeping normal frames fast.

### INV-C11 — AIFF Sign-Bit Validation & PCM16 Transcoding Bias **[FIXED & PROVEN — Medium]**
- **Location**: `src/sounds.ts:37-40, 90-99`
- **Invariant Claimed**: (a) `decodeAiffPcm` rejects negative 80-bit extended IEEE sample rates; (b) `AIFF PCM16 → WAV PCM16` is lossless.
- **Counterexample**:
  - Setting bit 15 of the AIFF COMM sample-rate exponent (`0x8000 | ...`) still decodes `sampleRate = 44100`.
  - Round-tripping PCM16 sample `+100` through `soundAsWav(aiff)` yields `+99` (`decodeWav` produces `100/32768`, `encodeWavPcm16` computes `100/32768 * 32767 = 99.9969...`, and `DataView.setInt16` truncates to `99`).
- **Suggested Fix**: Reject `(bytes[start + 8] & 0x80) !== 0` in `decodeAiffPcm`; use `Math.round(sample * 0x8000)` clamped to `[-0x8000, 0x7fff]` in `encodeAiffPcm16` and `encodeWavPcm16`.
- **[FIXED]**: `decodeAiffPcm` (`src/sounds.ts:38`) now throws on `(bytes[start + 8] & 0x80) !== 0`, and shared `writePcm16` (`src/sounds.ts:93-97`) scales by `Math.round(sample * 0x8000)` clamped to `[-0x8000, 0x7fff]`, making `PCM16 → float → PCM16` exact.

### INV-C12 — Strict Weak Ordering of `comparePalmDirectoryPaths` **[FIXED & PROVEN — High]**
- **Location**: `src/palm/palm-vfs.ts:66-95`
- **Invariant Claimed**: `comparePalmDirectoryPaths` defines a strict weak order suitable for `Array.prototype.sort` (specifically transitivity of equivalence: $a \sim b \wedge b \sim c \implies a \sim c$).
- **Counterexample**:
  ```js
  comparePalmDirectoryPaths("a/b", "a")   // => 0
  comparePalmDirectoryPaths("a", "a/c")   // => 0
  comparePalmDirectoryPaths("a/b", "a/c") // => 1 (≠ 0!)
  ```
- **Root Cause**: Line 89 returns `0` after comparing only `Math.min(a.length, b.length)` path segments instead of tie-breaking by `a.length - b.length`.
- **Suggested Fix**: Replace `return 0` at line 89 with `return a.length - b.length` (and similarly tie-break `a.bytes.length - b.bytes.length` at line 74).
- **[FIXED]**: `comparePalmDirectoryNames` now tie-breaks by `a.bytes.length` vs `b.bytes.length` (`src/palm/palm-vfs.ts:74`), and `comparePalmDirectoryPaths` splits via `palmPathSegments` and tie-breaks prefix paths by `a.length` vs `b.length` (`src/palm/palm-vfs.ts:77-95`), restoring strict weak ordering while preserving APFS directory order.

### INV-C13 — Finite Output Invariant of Palm INI Geometry/Rate Parsers **[FIXED & PROVEN — Medium]**
- **Location**: `src/palm/palm-ini.ts:102-132, 245-266`
- **Invariant Claimed**: `toPlaySpeedRates` and `toRectFromCorners` return only finite numbers (or `undefined`).
- **Counterexample**:
  ```js
  toPlaySpeedRates("inf,1,1")         // => [Infinity, 1, 1]
  toRectFromCorners("inf,0,inf,10")   // => [[Infinity, 0], [NaN, 10]]
  ```
- **Root Cause**: `toDouble("inf")` explicitly returns `Infinity` (`line 67`), which satisfies `rate > 0` in `toPlaySpeedRates` and produces `Infinity - Infinity = NaN` in `toRectFromCorners`.
- **Suggested Fix**: Check `Number.isFinite` in `toPlaySpeedRates`, `toRect`, `toRectFromCorners`, `toPoint`, and `toInsets`.
- **[FIXED]**: `toPoint`, `toRect`, `toInsets`, `toRectFromCorners` (including `width`/`height` differences), and `toPlaySpeedRates` (`src/palm/palm-ini.ts:105, 116, 128, 248-253, 265`) now require `Number.isFinite`, returning `undefined` for non-finite inputs.

### INV-C14 — SSIM `[0, 1]` Range & Small-Image Sensitivity **[FIXED & PROVEN — Medium]**
- **Location**: `src/xunfei/xunfei-diff.ts:141-196`
- **Invariant Claimed**: `compareScreenshots` returns `ssim ∈ [0, 1]`, with `ssim < 1` for completely different images.
- **Counterexample**:
  - 20×20 inverted checkerboard (`expected` 0/255 vs `actual` 255/0): `ssim = -0.9963 < 0`.
  - 11×11 solid black vs solid white: `similarity = 0`, `mse = 65025`, yet `ssim = 1`!
- **Root Cause**: (a) Negative covariance makes `(2*covar + C2) < 0` without clamping to `[0, 1]`. (b) Line 182–183 uses strict `< height - SSIM_WINDOW` (instead of `<=`), so `width <= 11 || height <= 11` runs 0 windows and returns fallback `1` at line 190.
- **Suggested Fix**: Use `<= height - win` with `win = Math.min(SSIM_WINDOW, width, height)`, and clamp SSIM to `[0, 1]` (or document `[-1, 1]`).
- **[FIXED]**: `calculateSSIM` (`src/xunfei/xunfei-diff.ts:144-195`) now uses adaptive window `win = Math.min(SSIM_WINDOW, width, height)`, inclusive loop bounds `<= height - win` / `<= width - win`, and clamps the returned SSIM to `[0, 1]`.

---

## Subsystem 3: Geometry, Layout, Atlas & Slice Math

### INV-G01 — 9-Patch Stretch-Guide & Resize Containment + Positive Dimensions **[PROVEN]**
- **Location**: `src/tiles.ts:15-26, 158-174`
- **Formal Statement**: Given integer `source = [x, y, w, h]` with $w, h \ge 1$ and integer `inner = [ix, iy, iw, ih]` with `inner ⊆ source` and $iw, ih \ge 1$:
  1. For every `side ∈ {0,1,2,3}` and finite `delta`, `inner' = offsetTileStretchGuide(source, inner, side, delta)` satisfies `inner' ⊆ source` and $iw', ih' \ge 1$.
  2. For every `corner ∈ {0,1,2,3}` and finite `point`, `r = resizeTileSlice({ index, source, inner }, corner, point)` satisfies $r.\text{source}[2], r.\text{source}[3] \ge 1$ and either `r.inner === undefined` or (`r.inner ⊆ r.source` and $r.\text{inner}[2], r.\text{inner}[3] \ge 1$).
- **Proof**:
  1. In `offsetTileStretchGuide`, let $m = [l, t, r, b] = \text{tileStretchMargins}(\text{source}, \text{inner})$. By precondition $l, r \ge 0$ and $l + r = w - iw \le w - 1$. For horizontal `side ∈ {0, 2}`, opposite margin $m_{\text{opp}} \le w - 1$, so upper clamp $U = w - m_{\text{opp}} - 1 \ge 0$. Clamping `margins[side]` to $[0, U]$ preserves $l', r' \ge 0$ and $l' + r' \le w - 1$, hence $iw' = w - l' - r' \ge 1$, $x + l' \ge x$, and $(x + l') + iw' = x + w - r' \le x + w$. Vertical sides are identical.
  2. In `resizeTileSlice`, if `right = true`, `px = round(max(x + 1, point.x)) >= x + 1`, so `source'[2] = px - x >= 1`; if `right = false`, `px = round(min(point.x, x + w - 1)) <= x + w - 1`, so `source'[2] = x + w - px >= 1`. Same for `y/h`. For `inner`, lines 167–171 compute the exact intersection of `inner` with `source'` and attach `result.inner` only if `iw > 0 && ih > 0`. $\blacksquare$

### INV-G02 — Tile MEX, `TILE_NUM` Sync, `tileRectFromPoints` Symmetry, & `moveTileRect` Containment **[PROVEN]**
- **Location**: `src/tiles.ts:57-62, 66-98, 113-131, 138-152`
- **Formal Statement**:
  1. `nextTileIndex(doc)` returns $\min\{k \in \mathbb{Z}_{\ge 1} \mid \text{IMG}k \notin \text{doc}\}$.
  2. Whenever `doc.hasSection("GLOBAL")`, `Number(doc.get("GLOBAL", "TILE_NUM")) === max(0, ...imgIndices)` holds after every `updateTileSlice(doc, slice)`, and after `removeTileSlice(doc, idx)` whenever `removeTileSlice` returns `true` (or unconditionally if `TILE_NUM` was already synchronized prior to the call).
  3. $\forall a, b \in \mathbb{R}^2$: `tileRectFromPoints(a, b)` equals `tileRectFromPoints(b, a)` and whenever defined has integer coords with $w, h \ge 1$.
  4. For integer $0 < w \le W, 0 < h \le H$ and finite $\Delta x, \Delta y$, `moveTileRect([x, y, w, h], Δx, Δy, W, H)` satisfies $0 \le x' \le W - w$ and $0 \le y' \le H - h$.
- **Proof**:
  1. `nextTileIndex` collects all `IMG<n>` indices into `used` and scans `index = 1, 2, ...` stopping at the first missing integer.
  2. `updateTileSlice` (lines 76, 88) unconditionally invokes `syncTileCount`, and `removeTileSlice` (line 129) invokes `if (removed) syncTileCount(document)`, which sets `TILE_NUM` to `highestTileIndex(document)` whenever `[GLOBAL]` exists (when `removed === false`, no `IMG` section changed, so an already-synchronized `TILE_NUM` remains synchronized).
  3. `Math.min(a.x, b.x)` and `Math.max(a.x, b.x)` are symmetric; `if (right <= left || bottom <= top) return` guarantees integer $w = \text{right} - \text{left} \ge 1, h \ge 1$.
  4. Since $W - w \ge 0$, $\text{clamp}(x + \Delta x, 0, W - w) \in [0, W - w]$, and rounding preserves integer bounds $[0, W - w]$. $\blacksquare$

### INV-G03 — Foreground Layer Slot Right-Inverse **[PROVEN]**
- **Location**: `src/preview-planes.ts:14-21`
- **Formal Statement**: $\forall k \in \mathbb{Z}_{\ge 0}:\ \text{foregroundSlot}(\text{foregroundLayer}(k)) = k$.
- **Proof**: For $k = 0$, `foregroundLayer(0) = "foreground"` and `foregroundSlot("foreground") = 0`. For $k \ge 1$, `foregroundLayer(k) = "foreground-" + (k + 1)` and `foregroundSlot` slices after `"foreground-"`, returning `Number(String(k + 1)) - 1 = k`. (Note: `"foreground-1"` also maps to $0$, so it is a right-inverse rather than a bijection over all `PreviewLayer` strings.) $\blacksquare$

### INV-G04 — Slice-Picker Zoom Anchor Fixed-Point Algebra **[PROVEN]**
- **Location**: `src/slice-picker-canvas.ts:75-83`
- **Formal Statement**: When `before.width > 0, before.height > 0` and scroll bounds are unclamped, `zoomAt(factor, cx, cy)` holds the image point under `(cx, cy)` stationary in viewport coordinates.
- **Proof**: Let $f_x = (c_x - L_0) / W_0$. After `zoomBy(factor)`, the canvas has rect $(L_1, W_1)$ and the same fractional point lies at $x_1 = L_1 + f_x W_1$. Incrementing `stage.scrollLeft` by $\Delta s = x_1 - c_x$ translates canvas viewport left to $L_2 = L_1 - \Delta s = c_x - f_x W_1$, so the new viewport position of the fractional point is $L_2 + f_x W_1 = c_x$. Identical on $y$. (Precondition: `before.width > 0 && before.height > 0`, unchecked in code if canvas is hidden.) $\blacksquare$

---

### INV-G05 — Well-Formed Non-Negative `tileRect` Dimensions **[FIXED & PROVEN — Medium]**
- **Location**: `src/tiles.ts:68-81`
- **Invariant Claimed**: `tileRect` rejects missing numeric fields and negative width/height.
- **Counterexample**:
  ```js
  tileRect("0,0,,10", false)     // => [0, 0, 0, 10]  (whereas android=true returns undefined)
  tileRect("0,0,-10,-5", false)  // => [0, 0, -10, -5] (passes unchecked into AtlasResolver Visual.source)
  ```
- **Root Cause**: `Number("") === 0` (finite), and `tileRect` never checks `part.trim() !== ""` or `w > 0 && h > 0`.
- **Suggested Fix**: Reject empty parts (`!part.trim()`) and require `parsed[2] >= 0 && parsed[3] >= 0` (or `> 0` for `SOURCE_RECT`).
- **[FIXED]**: `tileRect` (`src/tiles.ts:68-81`) now rejects empty/whitespace-only parts and negative width/height (`parsed[2] < 0 || parsed[3] < 0`) in both iOS and Android modes.

### INV-G06 — Full-Panel Predicate Consistency **[FIXED & PROVEN — Medium]**
- **Location**: `src/preview-items.ts:177-185, 675-688`
- **Invariant Claimed**: `previewContentVerticalBounds` uses the same full-panel definition as `isFullPanelPreviewItem`.
- **Counterexample**: For `item = { rect: { x: -10, y: -5, width: 100, height: 100 } }` on a `100×100` panel: `isFullPanelPreviewItem(item, 100, 100)` is `false` (right edge is `90 < 100`, bottom is `95 < 100`), yet `previewContentVerticalBounds([item], 100, 100)` filters `item` out as full-panel and returns `{ top: 0, height: 100 }` instead of `{ top: 0, height: 95 }`.
- **Root Cause**: Line 657 tests `rect.width >= panelWidth && rect.height >= panelHeight` instead of `isFullPanelPreviewItem({ rect }, panelWidth, panelHeight)`.
- **Suggested Fix**: Reuse `isFullPanelPreviewItem` at `src/preview-items.ts:657`.
- **[FIXED]**: `previewContentVerticalBounds` (`src/preview-items.ts:675-688`) now delegates directly to `!isFullPanelPreviewItem(item, panelWidth, panelHeight)`.

### INV-G07 — Finite List Bar Dimensions in `previewItems` **[FIXED & PROVEN — Medium]**
- **Location**: `src/preview-items.ts:437-487`
- **Invariant Claimed**: Every `PreviewItem` returned by `previewItems` has finite `rect` coordinates and dimensions.
- **Counterexample**: `IniDocument.parse("[LIST]\nTYPE=0\nCELL_SIZE=10,10\nPOS=0,0\nLIST_NUM=1e308\nLIST_ORDER=1\n")` yields `items[0].rect.width === Infinity`.
- **Root Cause**: Line 435 caps `visibleCount` at `256`, but line 469 multiplies `cell[0] * count` using uncapped `count`.
- **Suggested Fix**: Cap `count` (or validate `Number.isInteger(count) && count <= 256` / check `Number.isFinite(barWidth)`).
- **[FIXED]**: `listItems` (`src/preview-items.ts:439-448`) caps `barCount = Math.min(count, 256)` and rejects non-finite bar or cell extents; `paddedRect` (`src/preview-items.ts:325-339`) also clamps `left`/`top` into `[0, rect.width]`/`[0, rect.height]` and `right`/`bottom >= 0` so padded rectangles always stay contained inside `rect`.

### INV-G08 — Finite Offset Serialization in `baiduOffsetWriter` **[FIXED & PROVEN — Medium]**
- **Location**: `src/baidu-offsets.ts:19-21`
- **Invariant Claimed**: `baiduOffsetWriter` only writes valid integer `x,y` pairs to `[OFFSETn] POS`.
- **Counterexample**: Passing `[[NaN, Infinity]]` writes `[OFFSET1]\nPOS=NaN,Infinity` directly into `gen.ini`.
- **Root Cause**: Line 21 calls `offset.map(Math.round).join(",")` without checking `offset.every(Number.isFinite)`.
- **Suggested Fix**: Guard `if (!offset || !Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) return`.
- **[FIXED]**: `baiduOffsetWriter` (`src/baidu-offsets.ts:20`) now skips any offset whose `x` or `y` is non-finite (`!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])`).

---

## Subsystem 4: State Machines, History & Security

### INV-S01 — History Stack Boundedness & Coalescing Telescoping **[PROVEN]**
- **Location**: `src/history.ts:7-23`
- **Formal Statement**:
  1. After any `trimHistory(stack)`, `stack.length <= 200` unconditionally. After any `pushChange(stack, change, coalesce)`, `stack.length <= 200` holds under the inductive precondition `prior stack.length <= 200` (and unconditionally whenever `coalesce === false` or the coalescing guard does not match, because the coalescing branch at `src/history.ts:15-18` mutates the top entry in place without calling `trimHistory`).
  2. When `pushChange` coalesces $c_1, \dots, c_m$ on the same text path, the single stored entry has `before = c_1.before` and `after = c_m.after` whenever $c_i.\text{after} = c_{i+1}.\text{before}$.
- **Preconditions**: For (1) across arbitrary `pushChange` calls with `coalesce = true`, the stack must be maintained exclusively through `pushChange`/`trimHistory` (starting from `stack.length <= 200`).
- **Proof**:
  1. `trimHistory` (`lines 9-11`) splices `stack.length - 200` elements whenever `stack.length > 200`, establishing `stack.length <= 200` unconditionally. In `pushChange`, the non-coalescing branch pushes one entry and immediately invokes `trimHistory` (yielding `stack.length <= 200`); the coalescing branch (`lines 15-18`) does not change `stack.length`, preserving `stack.length <= 200` from the inductive precondition.
  2. Coalescing triggers only when `previous.path === change.path && previous.after === change.before` (`lines 16-17`), updating only `previous.after = change.after` while leaving `previous.before` intact. By induction, after $m$ contiguous coalesced changes, `entry = { before: c_1.before, after: c_m.after }`. $\blacksquare$

### INV-S02 — Read-Only Purity of `inspectSkin` **[PROVEN]**
- **Location**: `src/skin-preflight.ts:76-134`
- **Formal Statement**: `inspectSkin(archive)` never modifies `archive.revision`, `archive.changed`, `archive.names()`, or any file bytes in `archive`.
- **Proof**: By syntactic inspection of `inspectSkin` (`src/skin-preflight.ts:76-134`), the only methods invoked on `archive` are `archive.names()`, `archive.format`, `archive.isBdaConfig(path)`, and `archive.getBytes(path)`. None of these mutate `files`, `originals`, `canonicalToRaw`, `changed`, or `revision`. `checkIni` mutates only a freshly parsed `IniDocument` local and returns strings collected in `report.changes`. $\blacksquare$

### INV-S03 — Rust Source-Path Traversal / Symlink Rejection & Drag-File Containment **[PROVEN]**
- **Location**: `src-tauri/src/lib.rs:576-622`, `src-tauri/src/resource_drag.rs:86-115`
- **Formal Statement**:
  1. `source_target(root, path)` succeeds only if `path` is non-empty, contains only `Component::Normal` segments none of which are `.keyskin-source` or `.keyskin-manifest` (case-insensitive), and no existing prefix from `root` to `target` is a symlink.
  2. `drag_file(name, bytes)` creates a file strictly as a single direct child of a newly created unique temp directory (`fs::create_dir` fails if directory exists) with `bytes.len() <= 256 MiB` and `name` containing no `/`, `\`, `\0`, `.`, or `..`.
- **Proof**:
  1. `safe_source_path` (`lib.rs:582-588`) rejects empty paths and any component other than `Component::Normal(name)` where `!is_reserved_source_name(name)`, ruling out `RootDir`, `Prefix`, `ParentDir`, and `CurDir`. `source_target` (`lib.rs:606-621`) pushes each `Normal` component onto `root` and checks `fs::symlink_metadata(&target)` at every prefix, rejecting symlinks before any descendant is traversed. (Note: standard filesystem TOCTOU applies if an external process swaps a directory for a symlink between check and write.)
  2. `drag_file` (`resource_drag.rs:87-96`) requires exactly one `Component::Normal(_)` component, rejects `/`, `\`, and `\0`, enforces `bytes.len() <= MAX_SOURCE_BYTES`, and creates a fresh directory via `fs::create_dir` (atomic `mkdir` without `create_dir_all`) using PID + nanosecond timestamp + atomic counter. $\blacksquare$

### INV-S04 — Gesture Compaction Exactness under Homogeneous Kind Per Path **[PROVEN]**
- **Location**: `src/gesture-history.ts:4-22`
- **Formal Statement**: If every change targeting path $P$ within a single gesture shares the same `kind` (`"text"` or `"bytes"`) and forms a contiguous chain $c_1.\text{after} = c_2.\text{before}, \dots$, then `compactGestureChanges` produces one change per distinct path $P$ with `before = c_1.before` and `after = c_n.after`, preserving both forward redo and reverse undo semantics.
- **Proof**: Each distinct path $P$ maps to a unique key `${kind}:${P}` because `kind` is fixed per path. On first encounter of $P$, `result.push({ ...c_1 })` records `before = c_1.before`. Each subsequent encounter updates only `result[at].after = c_i.after`. Since distinct paths are independent, order across paths does not affect final state; for each path $P$, forward replay writes `c_n.after` and undo writes `c_1.before`. (Tightness of homogeneous-kind precondition proved by `INV-S05`.) $\blacksquare$

---

### INV-S05 — Gesture Compaction Order Preservation Across Mixed Kinds **[FIXED & PROVEN — High]**
- **Location**: `src/gesture-history.ts:4-21`
- **Invariant Claimed**: Replaying the compacted batch of a gesture forward produces the same final file state as replaying the original sequence of changes.
- **Counterexample**:
  ```js
  // Gesture records: text(p: A->B), bytes(p: B->C), text(p: C->D)
  // compactGestureChanges produces: [text(p: A->D), bytes(p: B->C)]
  // Forward replay writes D, then overwrites with C! (expected D, actual C)
  ```
- **Root Cause**: Line 9 keys deduplication by `${change.kind}:${change.path}` instead of `change.path`, folding the third change back into index 0 *before* the bytes change at index 1.
- **Suggested Fix**: Key by `change.path` alone, converting/retaining the initial `before` and updating `after` (or flush/preserve order whenever `kind` switches for the same `path`).
- **[FIXED]**: `compactGestureChanges` (`src/gesture-history.ts:4-21`) now tracks `lastByPath` keyed solely by `change.path`, folding into the previous entry only when `previous.kind === change.kind` and appending a new entry on `text`↔`bytes` transitions, preserving exact forward and undo replay.

### INV-S06 — Complete Path-Safety Validation in `safePath` **[FIXED & PROVEN — High]**
- **Location**: `src/skin-zip.ts:426-436`
- **Invariant Claimed**: `safePath(path)` rejects all paths unsafe across POSIX and Windows filesystems (including NUL bytes and Windows dot-dot variants).
- **Counterexample**:
  ```js
  safePath("a/b\0c.png")  // => true (NUL byte injection)
  safePath("a/.. /b.png") // => true (Windows strips trailing space -> "..")
  ```
- **Root Cause**: `safePath` checks only leading `/`, `\`, `^[A-Za-z]:`, and exact segment `".."`, omitting control characters (`\0`–`\x1f`) and Windows trailing spaces/dots on segments.
- **Suggested Fix**: Reject `[\x00-\x1f]` and check `part.trim() === ".."` / Windows reserved trailing dots/spaces per segment.
- **[FIXED]**: `safePath` (`src/skin-zip.ts:426-436`) now rejects `UNSAFE_PATH_CONTROL` (`[\x00-\x1f\x7f]`, including `\0`), `.`/`..` segments (including whitespace-padded variants), and Windows trailing space/dot segments (`part.endsWith(" ") || part.endsWith(".")`) while preserving valid relative paths and directory entries.

### INV-S07 — Private Path Redaction in `operationLogText` **[FIXED & PROVEN — High]**
- **Location**: `src/operations.ts:2-11`
- **Invariant Claimed**: `operationLogText` redacts all private absolute filesystem paths (e.g., `/Users/...`, `C:\...`) before displaying or logging errors.
- **Counterexample**:
  ```js
  operationLogText("ENOENT:/Users/alice/secret.bds")
  // => "ENOENT:/Users/alice/secret.bds" (private username & path leaked verbatim!)
  ```
- **Root Cause**: Line 10 requires the path to be preceded by `(^|[\s("'=])`, missing common error/JSON delimiters such as `:`, `,`, `[`, `{`.
- **Suggested Fix**: Broaden the leading delimiter class to `(^|[\s("'=:,\[{])`.
- **[FIXED]**: Broadened the leading path delimiter class in `operationLogText` (`src/operations.ts:10`) to `(^|[\s("'=:,;\[{<`@：（【])`, added optional `\\?\` Windows extended-path prefix matching, and excluded `` ` `` from path bodies without affecting `[origin]/...` URLs.

### INV-S08 — Preflight Detection of Non-Numeric `TILE_NUM` / `KEY_NUM` **[FIXED & PROVEN — Medium]**
- **Location**: `src/skin-preflight.ts:63-68`
- **Invariant Claimed**: `inspectSkin` flags invalid non-numeric `TILE_NUM` / `KEY_NUM` declarations regardless of whether section indices are contiguous.
- **Counterexample**: A `.til` file containing `[GLOBAL]\nTILE_NUM=abc\n[IMG1]\nSOURCE_RECT=0,0,10,10\n[IMG3]\nSOURCE_RECT=0,0,10,10\n` passes `inspectSkin` with `issues = []`.
- **Root Cause**: When sections are non-contiguous (`!contiguous`), line 64 checks `sections.some(name => Number(name.slice(3)) > Number(count))`. When `count = "abc"`, `Number(count)` is `NaN`, and every `> NaN` comparison evaluates to `false`.
- **Suggested Fix**: Check `!count || !/^\d+$/.test(count)` before the `Number(count)` comparison in the `!contiguous` branch.
- **[FIXED]**: `checkIni` (`src/skin-preflight.ts:64`) now checks `!count || !/^\d+$/.test(count)` before comparing section indices in the `!contiguous` branch, flagging non-numeric `TILE_NUM`/`KEY_NUM` unconditionally.

### INV-S09 — Referential Integrity of `imageRenameChanges` on Duplicate-Key BDS Styles **[FIXED & PROVEN — High]**
- **Location**: `src/image-rename.ts:8-51, 114-121`
- **Invariant Claimed**: Renaming an image updates every active reference to that image without corrupting unrelated references or leaving dangling references.
- **Counterexample**: In a BDS skin with `[STYLE1]\nNM_IMG=other,1\nNM_IMG=old,1\n`, calling `imageRenameChanges(archive, "light/skin/res/old.png", "renamed.png")` produces:
  ```ini
  [STYLE1]
  NM_IMG=renamed,1
  NM_IMG=old,1
  ```
  The unrelated `other,1` reference is overwritten with `renamed,1`, while the active `old,1` reference remains dangling!
- **Root Cause**: Line 72 calls `IniDocument.parse(before)` (default `duplicateKeys = "first"`) instead of `archive.readIni(config, before)` (`"last"` for BDS `default.css`). Iterating `document.entries(section)` hits the second `NM_IMG=old,1` line, but `document.set(section, "NM_IMG", "renamed,1")` modifies the *first* `NM_IMG` line (`other,1`).
- **Suggested Fix**: Use `archive.readIni(config, before)` (or update all matching duplicate lines directly when renaming).
- **[FIXED]**: Replaced `IniDocument` parse/set in `imageRenameChanges` with in-place `renameIniReferences` (`src/image-rename.ts:9-51, 114-121`), preserving line endings, whitespace, comments, and section gating while updating every matching duplicate key declaration without corrupting unrelated entries.

### INV-S10 — Cross-Layer Archive File-Count Cap Coherence **[FIXED & PROVEN — Medium]**
- **Location**: `src/skin-zip.ts:4` vs `src-tauri/src/lib.rs:62-63`
- **Invariant Claimed**: Any skin archive accepted by the TypeScript frontend (`SkinArchive`) fits within the Rust backend's source-workspace file limit.
- **Counterexample**: `src/skin-zip.ts:4` defines `MAX_FILES = 5_000`, whereas `src-tauri/src/lib.rs:62` defines `MAX_SOURCE_FILES: usize = 4096`. Any skin containing 4,097–5,000 files opens in `SkinArchive` but is rejected by Rust `write_source_files` / `sync_source_files` (`皮肤源码文件超过 4096 个`).
- **Suggested Fix**: Align `MAX_FILES` (TS) and `MAX_SOURCE_FILES` (Rust) to a single documented constant (e.g., `5000` in both, or `4096` in both).
- **[FIXED]**: Aligned `MAX_SOURCE_FILES` in `src-tauri/src/lib.rs:63` to `5000` matching `MAX_FILES = 5_000` in `src/skin-zip.ts:4`.
