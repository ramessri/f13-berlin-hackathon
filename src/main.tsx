import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StoryApp } from "./story/StoryApp";
import "./styles.css";

// Story mode (a new generated mystery each time) is the default. /?classic plays Four Minutes Dark.
const classic = new URLSearchParams(location.search).has("classic");
document.title = classic ? "Four Minutes Dark" : "Pocket Mysteries";

createRoot(document.getElementById("root")!).render(classic ? <App /> : <StoryApp />);
