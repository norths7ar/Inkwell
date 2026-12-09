import { createRoot } from "react-dom/client";
import "./styles/global.css";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/noto-serif-sc";
import "lxgw-wenkai-lite-webfont/lxgwwenkailite-regular.css";
import "lxgw-wenkai-lite-webfont/lxgwwenkailite-bold.css";
import "misans/lib/Normal/MiSans-Regular.min.css";
import "misans/lib/Normal/MiSans-Bold.min.css";
import App from "./app/App";
import { applyEditorPrefs, loadEditorPrefs } from "./lib/editorPrefs";

applyEditorPrefs(loadEditorPrefs());

const root = document.getElementById("root");
if (!root) throw new Error("Application root is missing");
createRoot(root).render(<App />);
