let loading: Promise<typeof import("./editor")> | undefined
export let editorReady = false

export function loadEditor() {
  return loading ??= import("./editor").then(module => {
    module.startEditor()
    editorReady = true
    document.dispatchEvent(new Event("editor-ready"))
    return module
  }).catch(error => { loading = undefined; throw error })
}
