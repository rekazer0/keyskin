type PreviewAnimationModule = typeof import("./preview-animation.ts")

let cachedModule: PreviewAnimationModule | undefined
let pendingLoad: Promise<PreviewAnimationModule> | undefined

export function loadedPreviewAnimation(): PreviewAnimationModule | undefined {
  return cachedModule
}

export async function loadPreviewAnimation(): Promise<PreviewAnimationModule> {
  if (cachedModule) return cachedModule
  if (!pendingLoad) {
    pendingLoad = import("./preview-animation.ts").then((module) => {
      cachedModule = module
      return module
    }).catch((error) => {
      pendingLoad = undefined
      throw error
    })
  }
  return pendingLoad
}
