import { initializeProjectChooser, projectChoice } from "../project-chooser"
import { bindDialog } from "../dialog.ts"
import { closeDialog } from "../motion"
import { newProjectDialog, newProjectForm, mobileNewName, newButton, eventLog, $ } from "./dom"
import { mobileLayoutQuery, mobilePortraitQuery } from "./platform"

export function wireNewProjectChooser(create: (id: string, name?: string) => void): void {
  newButton.addEventListener("click", startNewDocument)
  initializeProjectChooser(newProjectForm)
  bindDialog(newProjectDialog)
  const submitProject = () => {
    create(projectChoice(newProjectForm), mobileLayoutQuery.matches ? mobileNewName.value : undefined)
    mobileNewName.value = ""
  }
  mobileNewName.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return
    event.preventDefault()
    mobileNewName.blur()
  })
  newProjectDialog.addEventListener("close", () => {
    if (newProjectDialog.returnValue === "create") submitProject()
    else {
      mobileNewName.value = ""
      eventLog.dataset.kind = "success"
      eventLog.textContent = "新建皮肤已取消"
    }
  })
  const host = $("#file-project-chooser")
  const placeForm = () => {
    if (newProjectDialog.open) void closeDialog(newProjectDialog, "cancel")
    const portrait = mobilePortraitQuery.matches
    const parent = portrait ? newProjectDialog : host
    parent.append(newProjectForm)
  }
  placeForm()
  mobilePortraitQuery.addEventListener("change", placeForm)
  newProjectForm.addEventListener("submit", event => {
    event.preventDefault()
    const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null
    const confirmed = !submitter || submitter.value !== "cancel"
    if (newProjectDialog.open) void closeDialog(newProjectDialog, confirmed ? "create" : "cancel")
    else if (confirmed) submitProject()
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
