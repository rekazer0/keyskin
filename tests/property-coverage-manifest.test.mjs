// This inventory checks which historical commits are linked to property registrations.
// Reproducing a particular historical defect requires its own behavioral regression case.
import ts from 'typescript'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const BUG_FAMILY_MANIFEST = [
  {
    "id": "ZIP-REPAIR-01",
    "title": "Anti-Extraction & Corrupted ZIP / ZIP64 Archive Recovery",
    "suite": "property-zip.test.mjs",
    "commits": [
      "78fc627f2a6dfef4d2550378d97ff10efe852fac",
      "88d0ecc9d632e9ae15103086dfb1d9ed136849ed",
      "1807f26ca6c8520eb4ac8f5762dae3507789dc5a",
      "9c49cf79e09efacfbe8618ffd1b7d96862a2e101",
      "44c4a8fcc3f727a132187260a3fcffff9626dc75",
      "f205c3b2fddfde00198600a4428fbfc7d1e78269",
      "344f28526f17974b384c2432d8e2cf051aca51ac",
      "f61c0edb4946049ed50e9e631bd546fd1d443da6",
      "6bbdc35995442d719bb59aa6718f2b79211d7c6b"
    ]
  },
  {
    "id": "ZIP-SAFETY-02",
    "title": "ZIP Security Bounds, Zip-Slip Path Validation, UTF-8 Names & Folder Entries",
    "suite": "property-zip.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "720458170c55c084e85c3d9d8581ef2aacc0fb88",
      "db7ae487d195eafbfd9d6ff239f50072f0d88f37",
      "410ff9491e85b0ddda34d5c1d17e187e4f108124"
    ]
  },
  {
    "id": "INI-PARSE-03",
    "title": "INI Parsing, Trailing Section Notes, Duplicate-Key Priority, BOM, Noise Stripping & Slot Alignment",
    "suite": "property-ini.test.mjs",
    "commits": [
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "8cdf2e3b47533ac11e379a99cb21f6fff78c66e0",
      "300aaa9478d5a7a7e7aab17c9e6500c0b509d6ba",
      "bef501ca7103f3ce1c261b1e15b1cc56a2e5bf60",
      "281e6641f6abdac063b78af128ec0c16ea513afb",
      "01eb068db8a5e22f7d68ea4ac571f8dda3717b92",
      "ae6c46fb670483b0840f85d1c673b278467669ac"
    ]
  },
  {
    "id": "ARCHIVE-LAYOUT-04",
    "title": "SkinArchive Path Canonicalization, Theme Promotion, Info.txt Casing & Save Baseline Integrity",
    "suite": "property-skin-archive.test.mjs",
    "commits": [
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "0f590148c791af9cac0ab2a88ed7511031466bd5",
      "3172192ac2851d2963df8f63be3f684c4652e673",
      "04c79eaebbd9152ad27d7fedefd40605d3386928",
      "43f4dce000a2a38b0b75a00a45802c2e63cf1137",
      "da173c6985af2dc168e25316756ce9ada70da0fe",
      "533f367e0f9666b158397ad06fba45a170fda42e",
      "4b30e34f897f96b4e1be7e1c9fc49cd44236744c",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45"
    ]
  },
  {
    "id": "TILES-SLICE-05",
    "title": "Tile Slice Parsing, Android Leading-Int Tolerance, iOS Ordinal Reordering & 9-Patch SCALE",
    "suite": "property-geometry-history.test.mjs",
    "commits": [
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "0b1738eb160453d1025ed1f87e83377ed2f3e82b",
      "d5599d9d06cae9eed147eaebcb13c0a09d96d4de",
      "fbefdf76949374c4e51311e21774425809d1bd2a",
      "619a459637d9ef84083ca6f9343fe705f6baba92",
      "8ff17f4d8a262be4a34ca6ec332a511482766957",
      "70d35184680b30ed5034938d1cf065518221d46d",
      "294fc3b48fa137404580e96979fc9c13f826d267",
      "2c5fe7dfccc5a33a464487423207e14c9f95cd40",
      "9f26567ee4565665d616b5d1bd71e7cf7971f191",
      "f92d1df094bddd1ce349f33b7947ec6a418afecf"
    ]
  },
  {
    "id": "PNG-CODEC-06",
    "title": "PNG Codec Validation, Inflate-Bomb Guard, Round-Trip Fidelity & Image Manipulation Bounds",
    "suite": "property-codecs.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "6b00938ce2b6193fc9cdefc1159cd98513cd2870",
      "4cb27945d9d4948333192bd0059138b1fc323270",
      "5fc77137d00b313fa78f1fc9ca3d14d654322026",
      "17ab459f126e1041b233e81a3661d24d260777c2"
    ]
  },
  {
    "id": "GIF-CODEC-07",
    "title": "Animated GIF Quantization, Frame Delay Clamping & Encode/Decode Round-Trip",
    "suite": "property-codecs.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "bd32faba8365f4d566d9aca61bb94a5e63789b40",
      "4cd4ab470309115411c78bf13d66a686bf531ebf"
    ]
  },
  {
    "id": "AUDIO-CODEC-08",
    "title": "AIFF/AIFC/WAV Audio Decoding, Watermark Tolerance, Sample Clamping & Format Adaptation",
    "suite": "property-codecs.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "82495f5570556231c6ee4c541f37f315a853eca9",
      "d411e6d662092b4db30ddc85f2e575f37c15119c",
      "ac4ca4e8565112ee8ce99d477da98e78843f368d",
      "8cae47067d3b1b81799622169b7dcbc1d61510c5",
      "e6a2bd993c6d3112f0a9d93d26615d04e89d5614",
      "3a1110d896b4cd3c25ba823f217fefede9456d68",
      "6b00938ce2b6193fc9cdefc1159cd98513cd2870",
      "344f28526f17974b384c2432d8e2cf051aca51ac",
      "df2f26c9b4bdde29aaaf2621dc22f964c0924036"
    ]
  },
  {
    "id": "BDA-PROTO-09",
    "title": "BDA Protobuf Codec Bounds, Signed 64-bit Varint & Field-Preserving Mutations",
    "suite": "property-bda.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "b4632308b451719e163d2e8cc9817e590b7b4e29",
      "fac7aa71082596388b6f9b59feb35df67ace77e1",
      "489d1d9a7bd4969dcaf064e5ddb9c72044081aa7",
      "78807211acf94638fc7e2d0efbb50e40812eed5e",
      "5fc77137d00b313fa78f1fc9ca3d14d654322026"
    ]
  },
  {
    "id": "BDA-CONVERT-10",
    "title": "BDA Appearance Resolver, BDA↔Legacy Conversion & Animation Resource Naming",
    "suite": "property-bda.test.mjs",
    "commits": [
      "da09931206423e346e8458c52c9edd5188d11789",
      "6bcfbd8c51d77825acf4c83d8b405f1c318d73bc",
      "281e6641f6abdac063b78af128ec0c16ea513afb",
      "8ab6060b92fe4829f8f2ccaf34fe0cc4b7726b35",
      "48af7b171320bcd6ae6d54148deecf1fc0467175",
      "9f26567ee4565665d616b5d1bd71e7cf7971f191",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "bd32faba8365f4d566d9aca61bb94a5e63789b40"
    ]
  },
  {
    "id": "BDS-PACKAGE-11",
    "title": "BDS Android Package Structural Completion & BDI Panel Foreground Export",
    "suite": "property-bds-ios-font.test.mjs",
    "commits": [
      "300aaa9478d5a7a7e7aab17c9e6500c0b509d6ba",
      "3ccff6b9a44ab2440af17b219456973d6559ebe3",
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "281e6641f6abdac063b78af128ec0c16ea513afb",
      "882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "4309f4a35dfcbad74a6092dcea1e02c4466a4000"
    ]
  },
  {
    "id": "IOS-TOOLBAR-12",
    "title": "iOS/Android Toolbar Geometry, Integer POS, Split Backgrounds & iOS 26 Transparency",
    "suite": "property-bds-ios-font.test.mjs",
    "commits": [
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "5fae1d22256c7501b034841f945ee80ea2eff996",
      "d49977a78ae4f2ba688cce30e4015728f0612912",
      "882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1",
      "1cb9686ede7af8ba4d643445d8549bcc7d83392b",
      "4df0d76713e9f4636931cc4849ff2a5ac16382db",
      "87a712bdfd55c0358c2649285a42899ad8d76983",
      "c9ba3f4e7cac28a74ecd2a2cdb7cd7c0e78589d2",
      "d3474309a36fd51b80b6866ef482012db316f33c",
      "1aeb9229e48660a0a69f94cdf619b8365fb3dcfe",
      "3d4c38e230322b1e02b77141474dd2c5a0ab6298",
      "e8e8d4f60316c78b80b2d04ed551f5125a21851f",
      "bb4f752b80b0de37cc7e81a7fec8406452454962",
      "629af70161f43c48121ee1b7aca6d3120bfaa398",
      "ba18ea7085b48dfddd791030981ded54986e8235"
    ]
  },
  {
    "id": "FONT-BAKE-13",
    "title": "Export-Time Font Baking, Tile Atlas Packing & Non-Destructive Restore",
    "suite": "property-bds-ios-font.test.mjs",
    "commits": [
      "d2070ca4f3eab30fc59162db3a35c193d80913c7",
      "4ad3c3da7de13105bce26f215114fc9ba2341690",
      "956573ff279db5b555aca2863fd497728771ae4d",
      "72fdca4e2ab3b796c0834926fdef10009752c3be",
      "6c4ae15dae3fc6bf2bdb5e261fb5568ec90c9f8e",
      "80c615c187daa68fd7eacbe5aa8f2e3250bf935b"
    ]
  },
  {
    "id": "SSF-CONVERT-14",
    "title": "Sogou (.ssf) Text Decoding, Cross-Format Conversion Fidelity & Resolution Twin Mirroring",
    "suite": "property-formats.test.mjs",
    "commits": [
      "f059fe8233b80fb2ca863c522442ce34a30422b9",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "df2f26c9b4bdde29aaaf2621dc22f964c0924036",
      "3db9d1a22d40b15d21b89e3b3af890030c70e194",
      "19ce12bdb1800d4c951ff3ed8ae156796d4e38fa",
      "48af7b171320bcd6ae6d54148deecf1fc0467175",
      "689e07401985d47a65a6a358837351851b386f1f",
      "5c0ec0b0f88811ebda53e963da615ff74cb461b2",
      "2f6e792ed7226c4d5acd6df6c4a0182b5212de03",
      "d988f041e10906cbc93c476cfa60d10b456ef7c8",
      "4123d2d5f63bc1d6a75a02a9441695f6c347fa06",
      "789be489af5bc85d9062c8a82088f807c715fc2a",
      "8d7b692ea2173e7adb4aba10dc609e214bdee721",
      "9a32f31a5ff78febeb8e3e362486215a19a842ec",
      "ac0bc97da359e9fa9bd524d35c1d157c25fd4a9c",
      "5774c79e6c36bfe0e234e6bb9cda4a43b24b472e",
      "4cb27945d9d4948333192bd0059138b1fc323270",
      "6b00938ce2b6193fc9cdefc1159cd98513cd2870",
      "a149391a905ecf7f717a5d6566be64e3e975a807",
      "e057df2d0e92e21ae6e9bb670791b5c4c115fe13",
      "6c5146944d4b8754eb1476eca3c6af8729629d55"
    ]
  },
  {
    "id": "SSF-ANIM-15",
    "title": "Sogou Backlight, Natural Frame Ordering & Cross-Format Motion Conversion",
    "suite": "property-formats.test.mjs",
    "commits": [
      "bd32faba8365f4d566d9aca61bb94a5e63789b40",
      "4cd4ab470309115411c78bf13d66a686bf531ebf",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "6c5146944d4b8754eb1476eca3c6af8729629d55"
    ]
  },
  {
    "id": "PALM-SXI-16",
    "title": "Palm (.sxi) Models, Style Classification, Placeholder Filtering, Toolbar Variants & XML Plist Escaping",
    "suite": "property-formats.test.mjs",
    "commits": [
      "733189fdb59d5645f8c90c025873113baa5cc62c",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "c663baac4e087466b2143d34fa849977094fdbae",
      "c75e2e9fc3403008e878da2204457b2643fa07bb",
      "e4c1c9960da6272b0ad8fd7504519a80784abb85",
      "19114726d199e766d33bf4be5d38daf50390a7dc",
      "2d4c66ea0b229c5d1e035002b705ec8352ba474f",
      "19a1db0f67cfb570b26cf78008d74459c1a06225",
      "cd5ea9da1a50cd2331d9c6b447fc8fdd3302ff47",
      "1d94d57f8e9f479805026fa06e5c4f29cb17b7ee",
      "67a54efa3074d0846361f38ae6c92b61b4e74de9",
      "eafebcf7e3b8ed22ffd1077bc69a2b2793edef5d",
      "3c6b1e7cacead416478f787fffcae6d60c695828",
      "882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1",
      "1cb9686ede7af8ba4d643445d8549bcc7d83392b",
      "4df0d76713e9f4636931cc4849ff2a5ac16382db",
      "dec10e740f2d9a4f95d3e43ac1ab891c58dc5f91"
    ]
  },
  {
    "id": "LEGACY-ANIM-17",
    "title": "Legacy anim.ini Parsing, Sparse ANIM_NUM Preservation & Config Path Matching",
    "suite": "property-geometry-history.test.mjs",
    "commits": [
      "152ba4f0ac8146280a8c0bb4d280ca8af6beaba3",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "42d8cee8d3f68142d07042b4e5e2ea7406159aef",
      "7faade8b9cc47f5b6517f83feb199f4ac1654a89",
      "4db802319347ff90f09adbc2a9e4c514a04be308",
      "058070d5f428e613aea8b550df29d006e5db8930"
    ]
  },
  {
    "id": "PREVIEW-GEOM-18",
    "title": "Preview Layout Geometry, Key Padding, Surface Bounds, State TIP Priority & Action Navigation",
    "suite": "property-geometry-history.test.mjs",
    "commits": [
      "42d8cee8d3f68142d07042b4e5e2ea7406159aef",
      "01a5131f051eda095d899fb76e0383a2c484be66",
      "0a5dc880379e9e71099952287041642c5a029c41",
      "d9b46078b3843c0a4cb5d13b4a7f1862f66ce5a5",
      "33a6afc63352fa5cf31c49270e31b8f8e90036a5",
      "055e2e2e4242b6b91b401fc66658f81a09107b71",
      "c510acb0c2bf7a1e2c71960f77911ef9f9c2cb6e",
      "4f9ff070a9a9425d59fceb732b8bd02716ae6d04",
      "80c615c187daa68fd7eacbe5aa8f2e3250bf935b",
      "f92d1df094bddd1ce349f33b7947ec6a418afecf",
      "b72cca239104e564a569501cdb92f3ff9e4ac1d2",
      "2c7e0bffa83f89e5c01576fe78a217555335d515",
      "ea65cc1768a9eb70097c41555a82517c54ec0d8f",
      "769e26b5635929f569e582e8680167d592a871e2",
      "61ab4fcbf3765a406ca69bbc9aa0ecb41d9e9a19",
      "b09b1d946cce0a20086d749522cb95c9a76a57a1",
      "c26ab29f480bde1cf1a7d92509d69f872ee599ce",
      "70448328a18b73009ad0660e088ee4fa86588084",
      "a4ce4251880c6cfef16fa47be0b1789a01b6431d",
      "5ece6790940936f03718a9b5ca41414792945eed",
      "ae4bed9df54760945e9b22b88d210f9f85a4c227",
      "3e5eabf88fbb40c0f7b0ec4be97c8176d0ce5040",
      "27f2c8687e0ccbd0abef03bb8400db80818e69bd",
      "2b939bae8ce0b880dbf99a35aae88d981100238e",
      "6037cf1737e7a3bcfa5bdc907407c1332dacab11",
      "6df938e6e6d27057f8384104d878e2812858ed5d",
      "e8583869624503f54250a1367dae968f4261b69e",
      "1e4b2c0158081c45ab39510ec6f3f9c6133b53b7",
      "1639512acb7587329aaed725c8c604358219f656",
      "32750928a5e8b48d27af3dfcbad175e8fa9afb6a",
      "e29a95acff33fcb41a96dabf85fda7df452b663d",
      "058070d5f428e613aea8b550df29d006e5db8930",
      "affb168e8b9d1fe5ddfb16fe4ae0ae38f7096d38"
    ]
  },
  {
    "id": "LAYOUT-EDIT-19",
    "title": "Layout Key Arrangement, Drag Snap, Spacing Guides, Mixed Input, History Cap & Layout Conversion Regex",
    "suite": "property-geometry-history.test.mjs",
    "commits": [
      "db7ae487d195eafbfd9d6ff239f50072f0d88f37",
      "22166b269a0b083acb7542f063e2e0d83bf026d5",
      "ee8395f5f6764712f865b26f2ffd90f9831f1f2d",
      "6023d23b3ee6ce6cb59b634e231cebe901d5e80c",
      "4803b5c34db041c64d326aa561312af3a2613dc5",
      "72c3b910fd08c38cabde92bb7824bca31667e663",
      "4897b73fd82f0cd770fbd9e8409bfe553162c55c",
      "bb2f40095798d57c0b8d878fe58ac9c94756f492"
    ]
  },
  {
    "id": "EXPORT-META-20",
    "title": "SemVer Pre-release Ordering, Warning Grouping, Filename Sanitization, Error Text, Style Kind & Share Package Prep",
    "suite": "property-meta-ai-source.test.mjs",
    "commits": [
      "ec50fbca77a8d12a255cc8e8052b53f924857d85",
      "3a59d50efce07c89a807cc0692499e20b8916bc5",
      "f0e7dd13d7aafc5244ae407a39e71dc3f57af454",
      "13b0a848eace7717b9cb2a338982fd9f3b3a576e",
      "1719f06f09ff93ce79988321a78fef202eb2b002",
      "8d3403863e8ef1f3b699d4d287b1dbda0a8a96ae",
      "8af1ee63c2ed3cfce692909beadae5a35d259b73"
    ]
  },
  {
    "id": "AI-MODEL-21",
    "title": "AI Model Thinking-Level Resolution, Image Tinting & Workspace Patch Safety",
    "suite": "property-meta-ai-source.test.mjs",
    "commits": [
      "7ede584aef70bd977e209c0c01aeb59c84e351ad",
      "d415a81dac46efb7f48840f83368efc68704eb6a",
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "7612284908294b624a4202c73d10424c0e6f848d"
    ]
  },
  {
    "id": "XUNFEI-DIFF-22",
    "title": "Xunfei RGB SSIM Image Comparison & Orientation/State Preview",
    "suite": "property-formats.test.mjs",
    "commits": [
      "5a09eccbd660dc4efa0b4bd099dee91a11c91d45",
      "db7ae487d195eafbfd9d6ff239f50072f0d88f37",
      "179f6bb23bb516092223106b27a1ea824dbc090a"
    ]
  },
  {
    "id": "SOURCE-SYNC-23",
    "title": "Source Workspace Write-Echo Suppression & Source Value Range Replacement",
    "suite": "property-meta-ai-source.test.mjs",
    "commits": [
      "efc71109843b7ab18c6a7158f3defac7fcb6eb31",
      "794a474a8276140204bc5c549189e1975ec8dd11",
      "6ad760cf6944cc92314014a87f5b8c94de494e4e",
      "e18111407d9271aab5dde6aa86cc7290018ab861",
      "b5ec5e8c49de1fc402cb8c215abc979fbde57056"
    ]
  }
]

const TESTS_DIR = new URL('.', import.meta.url)

// Only top-level propertyTest calls with a predicate and a referenced commit list count.
// A comment, an unused SHA array, or a family attached to the wrong suite cannot satisfy the check.
function registeredFamilies(file) {
  const source = readFileSync(new URL(file, TESTS_DIR), 'utf8')
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const arrays = new Map()
  const families = new Map()
  for (const statement of tree.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer && ts.isArrayLiteralExpression(initializer)) {
          arrays.set(name.text, initializer.elements)
        }
      }
    }
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue
    const call = statement.expression
    if (!ts.isIdentifier(call.expression) || call.expression.text !== 'propertyTest') continue
    const [, , predicate, options] = call.arguments
    if (!options || !ts.isObjectLiteralExpression(options)) continue
    const option = key => options.properties.find(p => ts.isPropertyAssignment(p) && p.name.text === key)?.initializer
    const family = option('family')
    if (!family) continue
    assert.ok(ts.isStringLiteral(family) && (ts.isArrowFunction(predicate) || ts.isFunctionExpression(predicate)), file)
    const commits = option('commits')
    const list = commits && ts.isIdentifier(commits) && arrays.get(commits.text)
    assert.ok(list?.length, `missing commit list for ${family.text} in ${file}`)
    const registered = families.get(family.text) ?? new Set()
    for (const element of list) {
      assert.ok(ts.isStringLiteral(element), file)
      assert.match(element.text, /^[0-9a-f]{40}$/)
      registered.add(element.text)
    }
    families.set(family.text, registered)
  }
  return families
}

test('property registrations match the catalog of 23 families and 165 distinct commit references', () => {
  const expected = new Map(BUG_FAMILY_MANIFEST.map(({ id, suite, commits }) => [`${suite}/${id}`, new Set(commits)]))
  assert.equal(expected.size, 23)
  assert.equal(new Set(BUG_FAMILY_MANIFEST.flatMap(entry => entry.commits)).size, 165)
  const actual = new Map()
  for (const file of readdirSync(TESTS_DIR)) {
    if (!/^property-.*\.test\.mjs$/.test(file)) continue
    for (const [id, commits] of registeredFamilies(file)) actual.set(`${file}/${id}`, commits)
  }
  assert.deepEqual(actual, expected)
})
