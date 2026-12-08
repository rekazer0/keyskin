import { initializeProjectChooser, projectChoice } from "../project-chooser"
import { bindDialog } from "./ask"
import { closeDialog } from "../motion"
import { newProjectDialog, newProjectForm, newButton, eventLog, $ } from "./dom"
import { mobilePortraitQuery } from "./platform"

export function wireNewProjectChooser(create: (id: string) => void): void {
  newButton.addEventListener("click", startNewDocument)
  initializeProjectChooser(newProjectForm)
  bindDialog(newProjectDialog)
  newProjectDialog.addEventListener("close", () => {
    if (newProjectDialog.returnValue === "create") create(projectChoice(newProjectForm))
    else {
      eventLog.dataset.kind = "success"
      eventLog.textContent = "新建皮肤已取消"
    }
  })
  const host = $("#file-project-chooser")
  const placeForm = () => {
    if (newProjectDialog.open) newProjectDialog.close("cancel")
    const portrait = mobilePortraitQuery.matches
    const parent = portrait ? newProjectDialog : host
    parent.append(newProjectForm)
    newProjectForm.querySelector("h2")!.textContent = portrait ? "新建皮肤" : "内置模板"
  }
  placeForm()
  mobilePortraitQuery.addEventListener("change", placeForm)
  newProjectForm.addEventListener("submit", event => {
    event.preventDefault()
    const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null
    const confirmed = !submitter || submitter.value !== "cancel"
    if (newProjectDialog.open) void closeDialog(newProjectDialog, confirmed ? "create" : "cancel")
    else if (confirmed) create(projectChoice(newProjectForm))
  })
}

export function startNewDocument(): void {
  if (newButton.disabled) return
  if (!mobilePortraitQuery.matches) {
    $("#recent-files").click()
    newProjectForm.scrollIntoView({ block: "start" })
    newProjectForm.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
    return
  }
  newProjectDialog.returnValue = ""
  newProjectDialog.showModal()
}
