function ModePicker({ onSelect }) {
  return (
    <main className="mode-select">
      <section className="mode-panel">
        {/* ---- Header ---- */}
        <header className="mode-header">
          <div className="mode-logo">
            <div className="mode-logo-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L2 7l10 5 10-5-10-5z"/>
                <path d="M2 17l10 5 10-5"/>
                <path d="M2 12l10 5 10-5"/>
              </svg>
            </div>
            <span className="mode-logo-text">लिपि <span>AI</span></span>
          </div>

          <div className="mode-badge">Advanced Nepali Document Studio</div>

          <h1>
            Empowering&nbsp;
            <span className="highlight">Nepali</span>
            &nbsp;Creativity.
          </h1>
          <p className="mode-subtitle">
            A premium writing environment for professional Nepali documents. 
            Seamlessly switch between Word and Excel with real-time Roman-to-Devanagari transliteration.
          </p>
        </header>

        {/* ---- Cards ---- */}
        <div className="mode-grid">
          {/* Word Card */}
          <article 
            className="mode-card word-card"
            onClick={() => onSelect("word")}
          >
            <div className="mode-card-glow" />
            <div className="mode-card-content">
              <div className="mode-card-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                  <line x1="16" y1="13" x2="8" y2="13"/>
                  <line x1="16" y1="17" x2="8" y2="17"/>
                  <polyline points="10 9 9 9 8 9"/>
                </svg>
              </div>

              <h2>Word Processor</h2>
              <p>
                Professional document editing with live transliteration, 
                rich formatting, and native .docx support.
              </p>

              <ul className="mode-card-features">
                <li>Smart Transliteration Engine</li>
                <li>Rich Text & Table Editing</li>
                <li>Native .docx Import/Export</li>
                <li>Professional A4 Pagination</li>
              </ul>

              <button
                type="button"
                className="mode-button"
                id="open-word-mode"
              >
                Get Started
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </button>
            </div>
          </article>

          {/* Excel Card */}
          <article 
            className="mode-card excel-card"
            onClick={() => onSelect("excel")}
          >
            <div className="mode-card-glow" />
            <div className="mode-card-content">
              <div className="mode-card-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                  <line x1="3" y1="9" x2="21" y2="9"/>
                  <line x1="3" y1="15" x2="21" y2="15"/>
                  <line x1="9" y1="3" x2="9" y2="21"/>
                  <line x1="15" y1="3" x2="15" y2="21"/>
                </svg>
              </div>

              <h2>Data Sheets</h2>
              <p>
                Advanced spreadsheet management with Nepali input, 
                complex grid layouts, and .xlsx compatibility.
              </p>

              <ul className="mode-card-features">
                <li>Nepali Grid Input Support</li>
                <li>Excel Compatibility (.xlsx)</li>
                <li>Cell Merging & Styling</li>
                <li>Powerful Formula Support</li>
              </ul>

              <button
                type="button"
                className="mode-button"
                id="open-excel-mode"
              >
                Open Sheets
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </button>
            </div>
          </article>
        </div>

        <footer className="mode-footer">
          <p>लिपि AI Studio &nbsp;·&nbsp; v2.0</p>
          <p className="mode-footer-subtitle">The standard for Devanagari digital publishing.</p>
        </footer>
      </section>
    </main>
  );
}

export default ModePicker;
