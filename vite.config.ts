import compression from "@polka/compression"
import { defineConfig } from "vite"
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

export default defineConfig({
  base: "./",
  plugins: [{
    name: "compress-dev-responses",
    configureServer(server) { server.middlewares.use(compression({ level: 1 })) },
  }],
  // worktree 共用 node_modules 时，预构建缓存仍须各自独立。
  cacheDir: ".tmp/vite",
  build: {
    manifest: true,
    rollupOptions: {
      input: ["index.html", "picker.html"],
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll("\\", "/")
          if (normalized.includes("vite/preload-helper")) return "app-shared"
          if (normalized.includes("/node_modules/@codemirror/")) return "editor"
          if (normalized.includes("/node_modules/@earendil-works/pi-")) return "ai"
          if (normalized.includes("/node_modules/@wasm-audio-decoders/ogg-vorbis/")) return "audio"
          if (normalized.includes("/node_modules/fflate/")) return "skin-core"
          const src = normalized.split("/src/")[1]
          if (!src) return
          if (src === "keyboard.ts") return "app-shared"
          if ([
            "preview-items.ts", "ini.ts", "style-animation-fields.ts",
            "tiles.ts", "candidate-style.ts", "wheel-zoom.ts",
          ].includes(src)) return "preview-shared"
          if ([
            "skin.ts", "skin-zip.ts", "skin-zip-repair.ts", "skin-text.ts", "skin-file-index.ts",
            "zip-write.ts", "bytes.ts", "export.ts", "sound-paths.ts", "devices.ts",
            "preview-hints.ts", "json-value.ts", "png-size.ts",
          ].includes(src)) return "skin-core"
        },
      },
    },
    // 旧 Android WebView 兼容目标；运行时 API 由入口按需补齐。
    target: ["es2022", "chrome74"],
    minify: "esbuild",
    cssMinify: true,
    cssCodeSplit: true,
    // 预加载优化
    modulePreload: {
      polyfill: true,
    },
    // 优化 chunk 大小
    chunkSizeWarningLimit: 1000,
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    fs: {
      allow: [fileURLToPath(new URL(".", import.meta.url)), realpathSync(new URL("./node_modules", import.meta.url))],
    },
    watch: { ignored: ["**/src-tauri/**"] },
  },
  // 优化依赖预构建
  optimizeDeps: {
    // 启动时扫描全部源码，避免运行中发现新依赖触发重新预构建、旧 chunk 失效导致白屏
    entries: ["index.html", "picker.html", "src/**/*.ts"],
    include: [
      "@codemirror/commands",
      "@codemirror/lang-json",
      "@codemirror/language",
      "@codemirror/state",
      "@codemirror/view",
      "fflate",
    ],
  },
})

