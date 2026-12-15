import "./webview-compat"
import "@fontsource-variable/jetbrains-mono"
import "./tokens.css"
import "./components.css"
import "./style.css"
import "./project-chooser.css"
import { bindScrollbarActivity } from "./motion"
import { wireFileHome } from "./app/file-home"

bindScrollbarActivity(document)
wireFileHome()
