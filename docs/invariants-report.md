# KeySkin implicit invariants and regression evidence

This audit tracks 46 claims about parsers, codecs, geometry, editor state and filesystem handling. It contains 19 informal arguments and 27 historical counterexamples with executable regression checks (14 high severity and 13 medium severity). Universal verification remains open. A passing check covers only its fixtures or generated inputs.

| Subsystem | Arguments | Regression cases | Total |
|---|---:|---:|---:|
| Parsers and serializers | 5 | 9 | 14 |
| Binary codecs and converters | 6 | 8 | 14 |
| Geometry and layout | 4 | 4 | 8 |
| State, history and security | 4 | 6 | 10 |
| Total | 19 | 27 | 46 |

## Reproducing the checks

```sh
node scripts/repro-invariants.mjs --strict
node --test tests/invariants-*.test.mjs tests/property-*.test.mjs tests/skin-archive.test.mjs tests/ai-skin-workspace.test.mjs
```

The strict harness fails when a historical fixture violates its expectation. The test suites also exercise related inputs, including damaged ZIP directories, filename ordering, misaligned SSF image views and JSON updates that should leave the draft untouched. The latter two checks extend the original audit without changing its count.

The property manifest compares 23 families and 165 distinct commit references with top-level `propertyTest` registrations in their assigned suites. This checks traceability. A claim that a specific defect cannot recur requires a behavioral check for that defect. The catalog alone cannot establish coverage of every historical bug.

The counterexamples, original claims, line references and suggested fixes below describe the audited revisions. Current checks and their limits take precedence where behavior has changed. Arguments assume the stated preconditions and have not been machine checked.

## Subsystem 1: Parsers & Serializers

### INV-P01 — Lossless INI parse and serialization **[ARGUMENT]**

For either duplicate-key mode, an unedited document should satisfy `IniDocument.parse(s, mode).toString() === s`. In `src/ini.ts`, each iteration of `parseTemplate` advances past a nonempty substring, consuming CRLF as one ending. The contiguous slices partition the input, including a final line without an ending. The empty input produces no lines. Each slice is stored once as `raw` in an ordered block. Cached templates share those blocks until mutation detaches them. Serialization concatenates the raw lines in block order, independently of which duplicate key the lookup index selects.

### INV-P02 — Contiguous Collision-Free Section Renumbering **[ARGUMENT]**
- **Location**: `src/ini.ts:246-268`
- **Formal Statement**: For any `IniDocument` $D$, regex-literal `prefix`, and `order` $\in \{\text{"index"}, \text{"file"}\}$, letting $S = \{s \in D.\text{sections}() \mid s \text{ matches } \texttt{new RegExp(\`\textasciicircum\$\{prefix\}(\textbackslash\textbackslash d+)\$\`, order === "file" ? "i" : "")}\}$ (case-sensitive for `order = "index"`, case-insensitive `/i` for `order = "file"`) with $k = |S| > 0$:
  1. After `D.renumberSections(prefix, order)`, the set of renamed/matching sections is $\{\text{prefix}(b + j) \mid 0 \le j < k\}$ where $b = 1$ if `order="file"` else $\min(1, \min_{s \in S} \text{idx}(s))$.
  2. Simultaneous swaps (e.g., `[KEY2]` and `[KEY1]`) never collide or clobber each other.
- **Preconditions**: `prefix` contains no RegExp metacharacters; `sections()` deduplicates section names so duplicate headers of the same section rename identically.
- **Caller Check**: All call sites pass literal prefixes (`"KEY"`, `"IMG"`, `"STYLE"`).
- **Reasoning**:
  1. `this.sections()` (`src/ini.ts:178-187`) deduplicates headers via `new Set(...)`, so every $s \in S$ appears once in `numbered` (`src/ini.ts:248-251`).
  2. When `order="index"`, `numbered` is sorted by numeric `index`; `start = Math.min(1, numbered[0].index)` equals $0$ iff index $0$ exists, else $1$. When `order="file"`, `start = 1`.
  3. The target sequence $t_j = \text{prefix} \cdot (\text{start} + j)$ for $0 \le j < k$ is strictly increasing and therefore injective; `renamed` (`src/ini.ts:254-258`) stores the simultaneous substitution map $s_j \mapsto t_j$ for all $s_j \ne t_j$.
  4. The rewrite loop (`src/ini.ts:261-266`) inspects each line's *original* `line.section` against the immutable `renamed` map exactly once, replacing `[line.section]` with `[next]` and setting `line.section = next`. Because no line is visited twice, cyclic permutations (e.g., `KEY1 ↔ KEY2`) execute as a true simultaneous substitution without collision.

### INV-P03 — IEEE CRC-32 & Byte-Deterministic ZIP Consistency **[ARGUMENT]**
- **Location**: `src/zip-write.ts:8-69`, `src/skin-zip.ts:303-346`
- **Formal Statement**:
  1. `crc32(bytes)` computes the exact IEEE 802.3 CRC-32 (reflected polynomial `0xEDB88320`, initial `0xFFFFFFFF`, final XOR `0xFFFFFFFF`).
  2. For any `files` map with $n \le 65535$ entries, UTF-8 names $< 65536$ bytes, and total archive size $< 2^{32}$ bytes, `zipArchiveAsync(files)` is byte-deterministic across calls and produces a valid ZIP archive where every local header, central header, offset, CRC, and EOCD field agree and unpack losslessly via `parseZip` and `fflate.unzipSync`.
- **Preconditions**: $n \le 65535$, entry names $< 65536$ UTF-8 bytes, archive $< 4\text{ GiB}$ (enforced by `MAX_FILES = 5000` and `MAX_ARCHIVE_BYTES = 64 MiB` in `SkinArchive`).
- **Reasoning**:
  1. In `src/zip-write.ts`, `CRC_T0` implements eight reflected division steps for polynomial `0xEDB88320`. Each successive table advances the previous remainder by one zero byte. Linearity over GF(2) lets the eight contributions be XORed, with the incoming CRC mixed into the first four bytes in little-endian order. The tail uses the single-byte recurrence. Both the initial value and the final XOR are `0xffffffff`.
  2. `zipLocalHeader` / `zipCentralHeader` (`src/zip-write.ts:25-61`) hardcode `ZIP_UTF8_FLAG = 0x800`, `ZIP_VERSION = 20`, `ZIP_DOS_TIME = 0`, `ZIP_DOS_DATE = 33` (1980-01-01) — zero wall-clock or random inputs — and `deflateSync(data, { level: 6 })` is deterministic, ensuring byte-identical output.
  3. By induction over entry index $i = 0 \dots n-1$ (`src/skin-zip.ts:314-329`), `offset` before entry $i$ equals $\sum_{j < i} (\text{local}_j.\text{length} + \text{payload}_j.\text{length})$, which is written to central header field `+42`. After the loop, `offset` equals the exact start of the central directory, written to EOCD `+16`; `centralSize = sum(c.length)` is written to EOCD `+12`; `names.length` is written to EOCD `+8` and `+10`. Concatenating `[...chunks, ...centrals, end]` places every structure at its declared offset.

### INV-P04 — UTF-8 BOM Preservation on `SkinArchive.setText` **[ARGUMENT]**
- **Location**: `src/skin.ts:409-413, 421-425`
- **Formal Statement**: For any valid UTF-8 file $p$ in `SkinArchive`:
  - `getText(p)` strips a leading UTF-8 BOM (`0xEF 0xBB 0xBF`).
  - `setText(p, t)` writes a leading UTF-8 BOM iff the previous bytes of $p$ began with `0xEF 0xBB 0xBF` (or `t` itself starts with `\uFEFF`).
- **Reasoning**:
  1. `getText(p)` calls `fflate.strFromU8(bytes)` (`src/skin.ts:412`), which delegates to `TextDecoder("utf-8")` (default `ignoreBOM: false`), stripping the leading `0xEF 0xBB 0xBF`.
  2. `setText(p, t)` (`src/skin.ts:421-425`) inspects `current = this.getBytes(p)` and sets `marked = current?.[0] === 0xef && current[1] === 0xbb && current[2] === 0xbf && !t.startsWith("\uFEFF")`.
  3. `strToU8(marked ? "\uFEFF" + t : t)` emits `0xEF 0xBB 0xBF` at bytes `0..2` iff `marked` or `t.startsWith("\uFEFF")`. Hence a BOM-bearing file retains its BOM after `setText(p, getText(p) + ...)` and a non-BOM file never acquires one.

### INV-P05 — Idempotence & UTF-8 Validity of `withoutTextNoise` **[ARGUMENT]**
- **Location**: `src/skin-text.ts:6-14`
- **Formal Statement**: Whenever `withoutTextNoise(bytes)` returns `out !== undefined`:
  1. `out` is strictly valid UTF-8;
  2. `out.length === 0 || out[out.length - 1] !== 0`;
  3. `withoutTextNoise(out) === undefined` (idempotent).
- **Reasoning**:
  1. Line 8 trims all trailing `0x00` bytes, so `end === 0 || bytes[end - 1] !== 0`, establishing (2).
  2. Line 12 executes `strictUtf8.decode(body)` with `{ fatal: true }` and returns `undefined` on exception, establishing (1).
  3. In UTF-8, bytes `0xFF` and `0xFE` never appear anywhere in any valid UTF-8 byte sequence. Therefore `out` cannot satisfy `out[0] === 0xff && out[1] === 0xfe`. Combined with (2), on a second call `start === 0 && end === out.length`, hitting line 10 and returning `undefined`, establishing (3).

---

### INV-P06 — Asymmetric `IniDocument.remove` Postcondition **[REGRESSION — Medium]**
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

### INV-P07 — Cross-Section/Key Index Isolation in `IniDocument` **[REGRESSION — Medium]**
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

### INV-P08 — INI value round trips **[REGRESSION — High]**

Writing `"1\nB=2"` previously created a new key on reparse. In `src/ini.ts`, `set` and `appendSection` validate before mutation and reject CR or LF in values. For a successful write to a unique key, the expected value in memory and after reparse is `v.trimStart()`. Leading whitespace after the equals sign belongs to the formatting prefix. Existing prefixes and trailing spaces on nonempty values are preserved.

### INV-P09 — Total Non-Throwing XML Plist Parser & Entity Completeness **[REGRESSION — High]**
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

### INV-P10 — Well-Formed XML Plist Preservation & Prototype Safety **[REGRESSION — High]**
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

### INV-P11 — Bounds-Safe ZIP64 Extra Field Parsing in `normalizeArchive` **[REGRESSION — High]**
- **Location**: `src/skin-zip-repair.ts:16-45, 47-110, 112-157, 159-284`
- **Invariant Claimed**: `normalizeArchive(bytes)` safely tolerates malformed/corrupted ZIP structures without throwing out-of-bounds `RangeError`.
- **Counterexample**: A valid 1-file ZIP with central-directory `uncompressedSize = 0xFFFFFFFF`, `extraLength = 4`, and extra field `[0x01, 0x00, 0xFF, 0xFF]` (`id = 1`, declared `size = 65535`). `normalizeArchive(patched)` throws uncaught `RangeError: Offset is outside the bounds of the DataView` at `src/skin-zip-repair.ts:208`.
- **Root Cause**: Line 207 loops `cursor + 8 <= content + size` without checking `content + size <= end` (unlike `parseZip` at `src/skin-zip.ts:190` which guards `extraOffset + headerSize > extraEnd`).
- **Suggested Fix**: Add `if (content + size > end) break` before reading `data.getUint32` in `zip64Values`.
- **[FIXED]**: Clamped `end = Math.min(extra + extraLength, endOffset)` and guarded `if (content + size > end) break` in `zip64Values` (`src/skin-zip-repair.ts:213-234`), and added entry/offset bounds checks across `scanLocalHeaders`, `rebuildCentralDirectory`, `clearDecoyCentralEncryption`, and `normalizeArchive` (`src/skin-zip-repair.ts:21-24, 53-54, 121-125, 165-275`).

### INV-P12 — ZIP payload CRC-32 **[REGRESSION — High]**

Changing a stored payload from `hello` to `Xello` used to pass header-only checks. In `src/skin-zip.ts`, synchronous and progress-reporting extraction share `verifyPayload`. The local-header fallback matches available central records by physical offset. A deferred local CRC can be zero. The lazy index in `src/skin-file-index.ts` checks the payload when a file is first read, so opening an archive alone does not validate every entry.

A compatibility exception accepts a signed ZIP64 descriptor with matching sizes and zero CRCs in the local header, central record and descriptor. Such legacy Palm entries have no usable checksum. CRC-32 can detect accidental damage and provides no authentication.

### INV-P13 — Recover files when ZIP directory counts are incorrect **[REGRESSION — Medium]**

A ZIP with cleared EOCD counts could open as an empty archive. `normalizeArchive` in `src/skin-zip-repair.ts` reconstructs counts and directory length only when the central records extend from the stated offset to the EOCD. `indexSkinFiles` declines an apparently empty index with preceding data. If the reader had to recover files from local headers because the directory was empty, unreadable or used unsupported methods, saving rebuilds the ZIP. Tests compare both opening modes with the expected files and verify direct and edited exports with an independent unzip implementation.

### INV-P14 — Independent archive paths **[REGRESSION — High]**

In a single-theme BDS, writing and deleting `light/skin/Info.txt` used to overwrite and remove root `Info.txt`. A nested copy of `port/gen.ini` could also shadow the root layout. `src/skin.ts` assigns separate canonical names to these files. The root layout remains at `light/skin/port/gen.ini` and the nested copy is accessible through `canonicalSourcePath`. Deleting the root layout leaves its canonical path absent until explicitly recreated.

Root metadata and explicit theme copies remain distinct in flat BDS and BDA packages. When exporting to a single-theme BDI with one metadata slot, root information and preview take priority, with theme copies as fallbacks. The checks require listed canonical names to be readable. The reverse implication for arbitrary strings is too strong because some raw source names are accepted as aliases.

---

## Subsystem 2: Binary Codecs & Format Converters

### INV-C01 — Exact Lossless PNG RGBA Round-Trip **[ARGUMENT]**
- **Location**: `src/png-codec.ts:38-64, 66-170, 182-249`
- **Formal Statement**: For every `img = { width, height, data }` with `width, height ∈ ℤ⁺`, `width * height ≤ 4096²`, and `data.length === 4 * width * height`, `decodePng(encodePng(img))` equals `img` byte-for-byte.
- **Reasoning**:
  1. `encodePng` partitions pixels into two cases by unique RGBA count $U = |\text{colors}|$:
     - **Case 1 ($U \le 256$, `indexed = true`)**: `colors` builds a bijection from distinct 32-bit RGBA words `pixels.getUint32(4p)` to indices `0..U-1`. `palette[3i..3i+2] = [R,G,B]`, `alpha[i] = A`, `samples[p] = colors.get(word)`. IHDR sets `depth=8, colorType=3, interlace=0`, emitting `PLTE` and `tRNS` of lengths `3U` and `U`.
     - **Case 2 ($U > 256$, `indexed = false`)**: `samples = data`, `bpp = 4`, IHDR sets `depth=8, colorType=6, interlace=0`.
  2. For each scanline $y \in [0, h-1]$ and byte $x \in [0, \text{stride}-1]$, `encodePng` selects filter $f_y \in \{1, 2, 4\}$ (Sub/Up/Paeth) and stores $\text{raw}[y, x] = (\text{samples}[y, x] - P_{f_y}(\text{left}, \text{top}, \text{topLeft})) \bmod 256$.
  3. `zlibSync` / `unzlibSync` is lossless, and `expectedRaw = (stride + 1) * height` matches `raw.length` exactly.
  4. By strong induction on $(y, x)$ in lexicographic order in `unfilter` (`src/png-codec.ts:42-62`), prior reconstructed bytes `left`, `up`, `upLeft` equal `samples`, so `predictor` equals $P_{f_y}$ identically, and `(raw[y,x] + predictor) & 0xff = samples[y,x]`.
  5. In `writePixel` (`src/png-codec.ts:125-145`): for `colorType=3`, `v0 < U` indexes `palette` and `transparency` directly (no `??` fallback triggered); for `colorType=6, depth=8`, `to8(v) = v`. Thus every RGBA byte is recovered identically.

### INV-C02 — GIF Transparency Separation & Bounded Cumulative Timing Error **[ARGUMENT]**
- **Location**: `src/gif-encode.ts:10-12, 84-115, 267-272`
- **Formal Statement**:
  1. **Transparency Separation**: `mapFrameToIndices` maps pixel $p$ to `TRANSPARENT_INDEX = 255` iff `data[4p+3] < 16`, and to `[0, 254]` iff `data[4p+3] >= 16`.
  2. **Bounded Timing Drift**: For any sequence of frames with finite `delayMs` $\in [20, 655345]$, the cumulative timing error after $k$ frames satisfies $|E_k - T_k| \le 0.5$ centiseconds ($\le 5\text{ ms}$) for all $k \ge 0$, where $T_k = \sum_{i=1}^k d_i/10$ and $E_k = \sum_{i=1}^k c_i$.
- **Reasoning**:
  1. `MAX_COLORS = 255` (`src/gif-encode.ts:11`), `quantizePalette` returns `colorCount <= 255`, and `encodeAnimatedGif` sets `searchColors = Math.max(1, colorCount) <= 255`. In `mapFrameToIndices` (`src/gif-encode.ts:88-112`), `data[i+3] < 16` assigns `255` and `continue`s; otherwise the loop runs `c = 0..searchColors - 1 <= 254`, so `matched ∈ [0, 254]`.
  2. **Induction on $k$**: Base $k = 0$: $T_0 = E_0 = 0 \implies |E_0 - T_0| = 0 \le 0.5$.
     Inductive step: Assume $|E_k - T_k| \le 0.5$. Let $\delta = d_{k+1}/10 \in [2, 65534.5]$ and $T_{k+1} = T_k + \delta$. Then
     $$T_{k+1} - E_k = (T_k - E_k) + \delta \in [-0.5 + 2,\ 0.5 + 65534.5] = [1.5,\ 65535.0].$$
     Because JS `Math.round(x) = Math.floor(x + 0.5)`, for any $u \ge 1.5$ and integer $E_k$, $\text{round}(E_k + u) - E_k = \text{round}(u) \ge 2$, and for $u \le 65535.0$, $\text{round}(u) \le 65535$. Thus neither clamp (`Math.max(2, ...)` nor `Math.min(65535, ...)`) triggers, so $c_{k+1} = \text{round}(T_{k+1}) - E_k$, giving $E_{k+1} = \text{round}(T_{k+1})$, and hence $|E_{k+1} - T_{k+1}| \le 0.5$.

### INV-C03 — WAV Decoder Finiteness, Range, & Memory Bound **[ARGUMENT]**
- **Location**: `src/wav.ts:2-57`
- **Formal Statement**: Every call `decodeWav(bytes)` that returns normally satisfies:
  - $1 \le \text{channels} \le 32$, $1 \le \text{sampleRate} \le 384000$;
  - $\text{samplesDecoded} \cdot \text{channels} \cdot 4 \le 256\text{ MiB}$;
  - Every sample $s$ in `channelData[c][f]` satisfies `Number.isFinite(s)` and $-1 \le s \le 1$.
- **Reasoning**: Direct consequence of guards at lines 36 (`channels > 0 && channels <= 32 && sampleRate > 0 && sampleRate <= 384000`), 40 (`samplesDecoded * channels * 4 > 256 * 1024 * 1024`), 52 (`if (!Number.isFinite(value)) throw`), and 53 (`Math.max(-1, Math.min(1, value))`). Chunk loop progress is strictly monotonic (`offset = start + size + (size & 1) >= offset + 8`), guaranteeing termination in $\le \lfloor \text{bytes.length}/8 \rfloor$ iterations.

### INV-C04 — Encrypted SSF Container Non-Overlapping Bounds & Caps **[ARGUMENT]**
- **Location**: `src/ssf/ssf-container.ts:35-89`
- **Formal Statement**: Every map returned by `unpackSkinContainer(bytes)` has $|\text{files}| \le 5000$, case-insensitive unique paths, and every file payload is a disjoint subslice of `raw` with total size $\le \text{raw.length} \le 256\text{ MiB}$.
- **Reasoning**:
  1. Line 54 caps input at `MAX_ARCHIVE_BYTES` (64 MiB); line 60 caps `declared <= MAX_UNPACKED_BYTES` (256 MiB); `inflate` (`lines 35-50`) aborts if decompressed bytes exceed or fall short of `declared`.
  2. Line 66 guarantees `tableBytes / 4 <= MAX_FILES` and `8 + tableBytes <= raw.length`.
  3. Let $e_0 = 8 + \text{tableBytes}$. At iteration $i$, line 76 requires $\text{offset}_i \ge e_i$, line 79 requires $\text{nameBytes}_i \ge 2$ so $\text{body}_i = \text{offset}_i + 8 + \text{nameBytes}_i > \text{offset}_i$, and line 81–82 sets $e_{i+1} = \text{body}_i + \text{size}_i \le \text{raw.length}$. Therefore the slices $[\text{offset}_i, e_{i+1})$ are pairwise disjoint and contained in $[e_0, \text{raw.length}]$, so $\sum_i \text{size}_i \le \text{raw.length} \le 256\text{ MiB}$.
  4. Lines 84–85 reject any path whose `.toLowerCase()` is already in `seen`.

### INV-C05 — Conditional Bijection of `bdaStyleID` / `bdaStyleRef` **[ARGUMENT]**
- **Location**: `src/bda.ts:295-308`, `src/bda-convert.ts:16`
- **Formal Statement**: Restricted to $D = \{\text{"image"}, \text{"color"}, \text{"text"}\} \times ([0, 999999] \cap \mathbb{Z})$, `bdaStyleID` and `bdaStyleRef` are mutual inverses mapping $D$ bijectively onto $[1000000, 3999999] \cap \mathbb{Z}$, disjoint from `SOUND_STYLE_BASE = 4_000_000`.
- **Reasoning**: `STYLE_BASE` assigns bases $10^6, 2\cdot 10^6, 3\cdot 10^6$. For $k \in [0, 10^6 - 1]$, the three intervals $[10^6, 2\cdot 10^6 - 1]$, $[2\cdot 10^6, 3\cdot 10^6 - 1]$, $[3\cdot 10^6, 4\cdot 10^6 - 1]$ are pairwise disjoint and strictly below $4\cdot 10^6$. Thus for any $v = \text{BASE}[t] + k$, exactly one $t' \in \{\text{image}, \text{color}, \text{text}\}$ satisfies $0 \le v - \text{BASE}[t'] < 10^6$, namely $t' = t$ with key $k$.

### INV-C06 — Screenshot Diff Identity & Symmetry (`w, h ≥ 12`) **[ARGUMENT]**
- **Location**: `src/xunfei/xunfei-diff.ts:69-242`
- **Formal Statement**: For equal-dimension RGBA images $A, B$ with $w \ge 12, h \ge 12$:
  1. `compareScreenshots(A, A)` returns `diffPixelCount = 0, mse = 0, similarity = 100, ssim = 1, hotspots = []`.
  2. `compareScreenshots(A, B)` and `compareScreenshots(B, A)` return identical `(diffPixelCount, mse, similarity, ssim)`.
- **Reasoning**:
  1. When $A = B$, `rDiff = gDiff = bDiff = alphaDiff = 0` for every pixel, so `diffPixelCount = 0`, `mse = 0`, `similarity = 100`, `diffMask ≡ 0` (hence `hotspots = []`). In `calculateSSIM`, `mean1 = mean2`, `var1 = var2 = covar`, so numerator and denominator are identical and positive (`C1, C2 > 0`), yielding local SSIM $= 1$ on every window and mean `ssim = 1`.
  2. `Math.abs(a - b)`, `diff * diff`, `mean1 * mean2`, `mean1² + mean2²`, `var1 + var2`, and `covar = E[(X-μ_X)(Y-μ_Y)]` are all symmetric functions of `(data1, data2)`.

---

### INV-C07 — Termination of `resizeImage` on Degenerate Dimensions **[REGRESSION — High]**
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

### INV-C08 — Nine-Slice Buffer Bounds & Monotonicity **[REGRESSION — High]**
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

### INV-C09 — BDA Varint Sign Preservation & Style ID Disjointness **[REGRESSION — High]**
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

### INV-C10 — Sparse GIF colors **[REGRESSION — Medium]**

A fixed sampling stride missed an opaque red pixel at index 1 on a 256 × 256 transparent canvas, even when an opaque blue pixel at index 0 made the sample nonempty. In `src/gif-encode.ts`, every pixel meeting the alpha threshold contributes to a histogram with five bits per RGB channel. The regression checks exercise sparse colors within one frame and across frames. Quantization still merges colors and the palette supports at most 255 opaque entries.

### INV-C11 — AIFF Sign-Bit Validation & PCM16 Transcoding Bias **[REGRESSION — Medium]**
- **Location**: `src/sounds.ts:37-40, 90-99`
- **Invariant Claimed**: (a) `decodeAiffPcm` rejects negative 80-bit extended IEEE sample rates; (b) `AIFF PCM16 → WAV PCM16` is lossless.
- **Counterexample**:
  - Setting bit 15 of the AIFF COMM sample-rate exponent (`0x8000 | ...`) still decodes `sampleRate = 44100`.
  - Round-tripping PCM16 sample `+100` through `soundAsWav(aiff)` yields `+99` (`decodeWav` produces `100/32768`, `encodeWavPcm16` computes `100/32768 * 32767 = 99.9969...`, and `DataView.setInt16` truncates to `99`).
- **Suggested Fix**: Reject `(bytes[start + 8] & 0x80) !== 0` in `decodeAiffPcm`; use `Math.round(sample * 0x8000)` clamped to `[-0x8000, 0x7fff]` in `encodeAiffPcm16` and `encodeWavPcm16`.
- **[FIXED]**: `decodeAiffPcm` (`src/sounds.ts:38`) now throws on `(bytes[start + 8] & 0x80) !== 0`, and shared `writePcm16` (`src/sounds.ts:93-97`) scales by `Math.round(sample * 0x8000)` clamped to `[-0x8000, 0x7fff]`, making `PCM16 → float → PCM16` exact.

### INV-C12 — Strict Weak Ordering of `comparePalmDirectoryPaths` **[REGRESSION — High]**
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

### INV-C13 — Finite Output Invariant of Palm INI Geometry/Rate Parsers **[REGRESSION — Medium]**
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

### INV-C14 — SSIM range and edge coverage **[REGRESSION — Medium]**

Inverted checkerboards produced a negative score and small images could skip every window. A fixed stride also missed the last four rows and columns of a 15 × 15 image. In `src/xunfei/xunfei-diff.ts`, the window fits the smaller dimension, the stride is at least one and at most the window size, and the final window touches each far edge. SSIM is clamped to [0, 1]. It measures RGB and is rounded to four decimal places, so a score of 1 alone cannot establish byte identity.

---

## Subsystem 3: Geometry, Layout, Atlas & Slice Math

### INV-G01 — 9-Patch Stretch-Guide & Resize Containment + Positive Dimensions **[ARGUMENT]**
- **Location**: `src/tiles.ts:15-26, 158-174`
- **Formal Statement**: Given integer `source = [x, y, w, h]` with $w, h \ge 1$ and integer `inner = [ix, iy, iw, ih]` with `inner ⊆ source` and $iw, ih \ge 1$:
  1. For every `side ∈ {0,1,2,3}` and finite `delta`, `inner' = offsetTileStretchGuide(source, inner, side, delta)` satisfies `inner' ⊆ source` and $iw', ih' \ge 1$.
  2. For every `corner ∈ {0,1,2,3}` and finite `point`, `r = resizeTileSlice({ index, source, inner }, corner, point)` satisfies $r.\text{source}[2], r.\text{source}[3] \ge 1$ and either `r.inner === undefined` or (`r.inner ⊆ r.source` and $r.\text{inner}[2], r.\text{inner}[3] \ge 1$).
- **Reasoning**:
  1. In `offsetTileStretchGuide`, let $m = [l, t, r, b] = \text{tileStretchMargins}(\text{source}, \text{inner})$. By precondition $l, r \ge 0$ and $l + r = w - iw \le w - 1$. For horizontal `side ∈ {0, 2}`, opposite margin $m_{\text{opp}} \le w - 1$, so upper clamp $U = w - m_{\text{opp}} - 1 \ge 0$. Clamping `margins[side]` to $[0, U]$ preserves $l', r' \ge 0$ and $l' + r' \le w - 1$, hence $iw' = w - l' - r' \ge 1$, $x + l' \ge x$, and $(x + l') + iw' = x + w - r' \le x + w$. Vertical sides are identical.
  2. In `resizeTileSlice`, if `right = true`, `px = round(max(x + 1, point.x)) >= x + 1`, so `source'[2] = px - x >= 1`; if `right = false`, `px = round(min(point.x, x + w - 1)) <= x + w - 1`, so `source'[2] = x + w - px >= 1`. Same for `y/h`. For `inner`, lines 167–171 compute the exact intersection of `inner` with `source'` and attach `result.inner` only if `iw > 0 && ih > 0`.

### INV-G02 — Tile MEX, `TILE_NUM` Sync, `tileRectFromPoints` Symmetry, & `moveTileRect` Containment **[ARGUMENT]**
- **Location**: `src/tiles.ts:57-62, 66-98, 113-131, 138-152`
- **Formal Statement**:
  1. `nextTileIndex(doc)` returns $\min\{k \in \mathbb{Z}_{\ge 1} \mid \text{IMG}k \notin \text{doc}\}$.
  2. Whenever `doc.hasSection("GLOBAL")`, `Number(doc.get("GLOBAL", "TILE_NUM")) === max(0, ...imgIndices)` holds after every `updateTileSlice(doc, slice)`, and after `removeTileSlice(doc, idx)` whenever `removeTileSlice` returns `true` (or unconditionally if `TILE_NUM` was already synchronized prior to the call).
  3. $\forall a, b \in \mathbb{R}^2$: `tileRectFromPoints(a, b)` equals `tileRectFromPoints(b, a)` and whenever defined has integer coords with $w, h \ge 1$.
  4. For integer $0 < w \le W, 0 < h \le H$ and finite $\Delta x, \Delta y$, `moveTileRect([x, y, w, h], Δx, Δy, W, H)` satisfies $0 \le x' \le W - w$ and $0 \le y' \le H - h$.
- **Reasoning**:
  1. `nextTileIndex` collects all `IMG<n>` indices into `used` and scans `index = 1, 2, ...` stopping at the first missing integer.
  2. `updateTileSlice` (lines 76, 88) unconditionally invokes `syncTileCount`, and `removeTileSlice` (line 129) invokes `if (removed) syncTileCount(document)`, which sets `TILE_NUM` to `highestTileIndex(document)` whenever `[GLOBAL]` exists (when `removed === false`, no `IMG` section changed, so an already-synchronized `TILE_NUM` remains synchronized).
  3. `Math.min(a.x, b.x)` and `Math.max(a.x, b.x)` are symmetric; `if (right <= left || bottom <= top) return` guarantees integer $w = \text{right} - \text{left} \ge 1, h \ge 1$.
  4. Since $W - w \ge 0$, $\text{clamp}(x + \Delta x, 0, W - w) \in [0, W - w]$, and rounding preserves integer bounds $[0, W - w]$.

### INV-G03 — Foreground Layer Slot Right-Inverse **[ARGUMENT]**
- **Location**: `src/preview-planes.ts:14-21`
- **Formal Statement**: $\forall k \in \mathbb{Z}_{\ge 0}:\ \text{foregroundSlot}(\text{foregroundLayer}(k)) = k$.
- **Reasoning**: For $k = 0$, `foregroundLayer(0) = "foreground"` and `foregroundSlot("foreground") = 0`. For $k \ge 1$, `foregroundLayer(k) = "foreground-" + (k + 1)` and `foregroundSlot` slices after `"foreground-"`, returning `Number(String(k + 1)) - 1 = k`. (Note: `"foreground-1"` also maps to $0$, so it is a right-inverse rather than a bijection over all `PreviewLayer` strings.)

### INV-G04 — Slice-Picker Zoom Anchor Fixed-Point Algebra **[ARGUMENT]**
- **Location**: `src/slice-picker-canvas.ts:75-83`
- **Formal Statement**: When `before.width > 0, before.height > 0` and scroll bounds are unclamped, `zoomAt(factor, cx, cy)` holds the image point under `(cx, cy)` stationary in viewport coordinates.
- **Reasoning**: Let $f_x = (c_x - L_0) / W_0$. After `zoomBy(factor)`, the canvas has rect $(L_1, W_1)$ and the same fractional point lies at $x_1 = L_1 + f_x W_1$. Incrementing `stage.scrollLeft` by $\Delta s = x_1 - c_x$ translates canvas viewport left to $L_2 = L_1 - \Delta s = c_x - f_x W_1$, so the new viewport position of the fractional point is $L_2 + f_x W_1 = c_x$. Identical on $y$. (Precondition: `before.width > 0 && before.height > 0`, unchecked in code if canvas is hidden.)

---

### INV-G05 — Well-Formed Non-Negative `tileRect` Dimensions **[REGRESSION — Medium]**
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

### INV-G06 — Full-Panel Predicate Consistency **[REGRESSION — Medium]**
- **Location**: `src/preview-items.ts:177-185, 675-688`
- **Invariant Claimed**: `previewContentVerticalBounds` uses the same full-panel definition as `isFullPanelPreviewItem`.
- **Counterexample**: For `item = { rect: { x: -10, y: -5, width: 100, height: 100 } }` on a `100×100` panel: `isFullPanelPreviewItem(item, 100, 100)` is `false` (right edge is `90 < 100`, bottom is `95 < 100`), yet `previewContentVerticalBounds([item], 100, 100)` filters `item` out as full-panel and returns `{ top: 0, height: 100 }` instead of `{ top: 0, height: 95 }`.
- **Root Cause**: Line 657 tests `rect.width >= panelWidth && rect.height >= panelHeight` instead of `isFullPanelPreviewItem({ rect }, panelWidth, panelHeight)`.
- **Suggested Fix**: Reuse `isFullPanelPreviewItem` at `src/preview-items.ts:657`.
- **[FIXED]**: `previewContentVerticalBounds` (`src/preview-items.ts:675-688`) now delegates directly to `!isFullPanelPreviewItem(item, panelWidth, panelHeight)`.

### INV-G07 — Finite List Bar Dimensions in `previewItems` **[REGRESSION — Medium]**
- **Location**: `src/preview-items.ts:437-487`
- **Invariant Claimed**: Every `PreviewItem` returned by `previewItems` has finite `rect` coordinates and dimensions.
- **Counterexample**: `IniDocument.parse("[LIST]\nTYPE=0\nCELL_SIZE=10,10\nPOS=0,0\nLIST_NUM=1e308\nLIST_ORDER=1\n")` yields `items[0].rect.width === Infinity`.
- **Root Cause**: Line 435 caps `visibleCount` at `256`, but line 469 multiplies `cell[0] * count` using uncapped `count`.
- **Suggested Fix**: Cap `count` (or validate `Number.isInteger(count) && count <= 256` / check `Number.isFinite(barWidth)`).
- **[FIXED]**: `listItems` (`src/preview-items.ts:439-448`) caps `barCount = Math.min(count, 256)` and rejects non-finite bar or cell extents; `paddedRect` (`src/preview-items.ts:325-339`) also clamps `left`/`top` into `[0, rect.width]`/`[0, rect.height]` and `right`/`bottom >= 0` so padded rectangles always stay contained inside `rect`.

### INV-G08 — Finite Offset Serialization in `baiduOffsetWriter` **[REGRESSION — Medium]**
- **Location**: `src/baidu-offsets.ts:19-21`
- **Invariant Claimed**: `baiduOffsetWriter` only writes valid integer `x,y` pairs to `[OFFSETn] POS`.
- **Counterexample**: Passing `[[NaN, Infinity]]` writes `[OFFSET1]\nPOS=NaN,Infinity` directly into `gen.ini`.
- **Root Cause**: Line 21 calls `offset.map(Math.round).join(",")` without checking `offset.every(Number.isFinite)`.
- **Suggested Fix**: Guard `if (!offset || !Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) return`.
- **[FIXED]**: `baiduOffsetWriter` (`src/baidu-offsets.ts:20`) now skips any offset whose `x` or `y` is non-finite (`!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])`).

---

## Subsystem 4: State Machines, History & Security

### INV-S01 — History Stack Boundedness & Coalescing Telescoping **[ARGUMENT]**
- **Location**: `src/history.ts:7-23`
- **Formal Statement**:
  1. After any `trimHistory(stack)`, `stack.length <= 200` unconditionally. After any `pushChange(stack, change, coalesce)`, `stack.length <= 200` holds under the inductive precondition `prior stack.length <= 200` (and unconditionally whenever `coalesce === false` or the coalescing guard does not match, because the coalescing branch at `src/history.ts:15-18` mutates the top entry in place without calling `trimHistory`).
  2. When `pushChange` coalesces $c_1, \dots, c_m$ on the same text path, the single stored entry has `before = c_1.before` and `after = c_m.after` whenever $c_i.\text{after} = c_{i+1}.\text{before}$.
- **Preconditions**: For (1) across arbitrary `pushChange` calls with `coalesce = true`, the stack must be maintained exclusively through `pushChange`/`trimHistory` (starting from `stack.length <= 200`).
- **Reasoning**:
  1. `trimHistory` (`lines 9-11`) splices `stack.length - 200` elements whenever `stack.length > 200`, establishing `stack.length <= 200` unconditionally. In `pushChange`, the non-coalescing branch pushes one entry and immediately invokes `trimHistory` (yielding `stack.length <= 200`); the coalescing branch (`lines 15-18`) does not change `stack.length`, preserving `stack.length <= 200` from the inductive precondition.
  2. Coalescing triggers only when `previous.path === change.path && previous.after === change.before` (`lines 16-17`), updating only `previous.after = change.after` while leaving `previous.before` intact. By induction, after $m$ contiguous coalesced changes, `entry = { before: c_1.before, after: c_m.after }`.

### INV-S02 — Read-Only Purity of `inspectSkin` **[ARGUMENT]**
- **Location**: `src/skin-preflight.ts:76-134`
- **Formal Statement**: `inspectSkin(archive)` never modifies `archive.revision`, `archive.changed`, `archive.names()`, or any file bytes in `archive`.
- **Reasoning**: By syntactic inspection of `inspectSkin` (`src/skin-preflight.ts:76-134`), the only methods invoked on `archive` are `archive.names()`, `archive.format`, `archive.isBdaConfig(path)`, and `archive.getBytes(path)`. None of these mutate `files`, `originals`, `canonicalToRaw`, `changed`, or `revision`. `checkIni` mutates only a freshly parsed `IniDocument` local and returns strings collected in `report.changes`.

### INV-S03 — Rust Source-Path Traversal / Symlink Rejection & Drag-File Containment **[ARGUMENT]**
- **Location**: `src-tauri/src/lib.rs:576-622`, `src-tauri/src/resource_drag.rs:86-115`
- **Formal Statement**:
  1. `source_target(root, path)` succeeds only if `path` is non-empty, contains only `Component::Normal` segments none of which are `.keyskin-source` or `.keyskin-manifest` (case-insensitive), and no existing prefix from `root` to `target` is a symlink.
  2. `drag_file(name, bytes)` creates a file strictly as a single direct child of a newly created unique temp directory (`fs::create_dir` fails if directory exists) with `bytes.len() <= 256 MiB` and `name` containing no `/`, `\`, `\0`, `.`, or `..`.
- **Reasoning**:
  1. `safe_source_path` (`lib.rs:582-588`) rejects empty paths and any component other than `Component::Normal(name)` where `!is_reserved_source_name(name)`, ruling out `RootDir`, `Prefix`, `ParentDir`, and `CurDir`. `source_target` (`lib.rs:606-621`) pushes each `Normal` component onto `root` and checks `fs::symlink_metadata(&target)` at every prefix, rejecting symlinks before any descendant is traversed. (Note: standard filesystem TOCTOU applies if an external process swaps a directory for a symlink between check and write.)
  2. `drag_file` (`resource_drag.rs:87-96`) requires exactly one `Component::Normal(_)` component, rejects `/`, `\`, and `\0`, enforces `bytes.len() <= MAX_SOURCE_BYTES`, and creates a fresh directory via `fs::create_dir` (atomic `mkdir` without `create_dir_all`) using PID + nanosecond timestamp + atomic counter.

### INV-S04 — Gesture Compaction Exactness under Homogeneous Kind Per Path **[ARGUMENT]**
- **Location**: `src/gesture-history.ts:4-22`
- **Formal Statement**: If every change targeting path $P$ within a single gesture shares the same `kind` (`"text"` or `"bytes"`) and forms a contiguous chain $c_1.\text{after} = c_2.\text{before}, \dots$, then `compactGestureChanges` produces one change per distinct path $P$ with `before = c_1.before` and `after = c_n.after`, preserving both forward redo and reverse undo semantics.
- **Reasoning**: The `lastByPath` map tracks the most recent result index per path. On first encounter of $P$, `result.push({ ...c_1 })` records `before = c_1.before`. Each subsequent encounter updates only `result[at].after = c_i.after`. Since distinct paths are independent, order across paths does not affect final state; for each path $P$, forward replay writes `c_n.after` and undo writes `c_1.before`.

---

### INV-S05 — Gesture Compaction Order Preservation Across Mixed Kinds **[REGRESSION — High]**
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

### INV-S06 — Complete Path-Safety Validation in `safePath` **[REGRESSION — High]**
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

### INV-S07 — Private paths in operation logs **[REGRESSION — High]**

`operationLogText` in `src/operations.ts` previously left paths visible in errors such as `ENOENT:/Users/alice/secret.bds`. Checks cover supported POSIX roots and Windows drive paths after delimiters and Chinese text, plus preservation of URL paths after origin masking. The matcher recognizes selected path forms. Logs may still contain private data outside those patterns.

### INV-S08 — Non-numeric INI counts **[REGRESSION — Medium]**

A comparison against `Number("abc")` missed invalid declarations in gapped lists. Zero-based lists returned before validation. In `src/skin-preflight.ts`, `checkIni` flags nonempty, non-decimal `TILE_NUM` and `KEY_NUM` values for manual review before checking the numbering scheme. The fixtures cover both gapped and zero-based sections.

### INV-S09 — Referential Integrity of `imageRenameChanges` on Duplicate-Key BDS Styles **[REGRESSION — High]**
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

### INV-S10 — Cross-Layer Archive File-Count Cap Coherence **[REGRESSION — Medium]**
- **Location**: `src/skin-zip.ts:4` vs `src-tauri/src/lib.rs:62-63`
- **Invariant Claimed**: Any skin archive accepted by the TypeScript frontend (`SkinArchive`) fits within the Rust backend's source-workspace file limit.
- **Counterexample**: `src/skin-zip.ts:4` defines `MAX_FILES = 5_000`, whereas `src-tauri/src/lib.rs:62` defines `MAX_SOURCE_FILES: usize = 4096`. Any skin containing 4,097–5,000 files opens in `SkinArchive` but is rejected by Rust `write_source_files` / `sync_source_files` (`皮肤源码文件超过 4096 个`).
- **Suggested Fix**: Align `MAX_FILES` (TS) and `MAX_SOURCE_FILES` (Rust) to a single documented constant (e.g., `5000` in both, or `4096` in both).
- **[FIXED]**: Aligned `MAX_SOURCE_FILES` in `src-tauri/src/lib.rs:63` to `5000` matching `MAX_FILES = 5_000` in `src/skin-zip.ts:4`.
