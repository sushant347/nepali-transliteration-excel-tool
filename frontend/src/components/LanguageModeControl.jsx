function LanguageModeControl({ value, onChange, compact = false }) {
  const options = [
    { id: "transliterate", label: compact ? "Roman → नेपाली" : "Transliterate Roman Nepali" },
    { id: "translate", label: compact ? "English → नेपाली" : "Translate English" },
  ];

  return (
    <div
      className={`language-mode-control${compact ? " compact" : ""}`}
      role="group"
      aria-label="Input mode"
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={value === option.id ? "active" : ""}
          aria-pressed={value === option.id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default LanguageModeControl;
