import { type TextVisual } from "../atlas.ts"
import type { NativeScene, SceneLayer } from "../native-scene.ts"
import { candidateBackgroundPreview, toolbarPreview } from "./canvas-interaction"

type CandidateScene = { bar: SceneLayer[]; pressedBar?: SceneLayer[]; icons: NativeScene }
export type CandidateText = { words?: TextVisual; first?: TextVisual; input?: TextVisual }

/** The toolbar canvas follows the keyboard state; the bar's backdrop does not change with it. */
export function setCandidateScenes(build: (state: number | undefined) => Promise<CandidateScene>): void {
  const scenes = new Map<number | undefined, Promise<CandidateScene>>()
  const scene = (state: number | undefined) => {
    let built = scenes.get(state)
    if (!built) scenes.set(state, built = build(state))
    return built
  }
  toolbarPreview.setScene((state) => scene(state).then(({ icons }) => icons))
  candidateBackgroundPreview.setScene(() => scene(undefined).then(({ bar, pressedBar }) => ({ background: bar, pressedBackground: pressedBar, keys: [] })))
}
