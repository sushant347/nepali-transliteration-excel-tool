import { useState } from "react";

import ModePicker from "./components/ModePicker";
import Translator from "./components/Translator";
import WordEditor from "./components/WordEditor";

function App() {
  const [mode, setMode] = useState("");

  if (!mode) {
    return <ModePicker onSelect={setMode} />;
  }

  if (mode === "word") {
    return <WordEditor />;
  }

  return <Translator />;
}

export default App;
