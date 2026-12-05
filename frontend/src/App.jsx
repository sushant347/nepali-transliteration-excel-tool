import { useCallback, useState } from "react";

import ModePicker from "./components/ModePicker";
import Translator from "./components/Translator";
import WordEditor from "./components/WordEditor";

function App() {
  const [mode, setMode] = useState("");

  const handleNavigate = useCallback((nextMode) => {
    if (nextMode === mode) return;
    if (window.isAppDirty === true) {
      const confirmed = window.confirm(
        "You have unsaved changes in this workspace. Switch modes without exporting?"
      );
      if (!confirmed) return;
    }
    window.isAppDirty = false;
    window.triggerExport = null;
    setMode(nextMode);
  }, [mode]);

  if (!mode) {
    return <ModePicker onSelect={handleNavigate} />;
  }

  if (mode === "word") {
    return <WordEditor onNavigate={handleNavigate} />;
  }

  return <Translator onNavigate={handleNavigate} />;
}

export default App;
