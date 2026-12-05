# Language data

`lexicon.v1.json` is the versioned source for the app's local language mappings. It is loaded by the Django API and included in the PyInstaller desktop backend.

## Structure

- `romanized_words`: sound-based Roman spellings and project overrides. Values are ordered alternatives; the first value is the default.
- `romanized_phrases`: exact Roman phrases whose spelling is a proper name or established form.
- `english_words`: English words mapped to Nepali meanings. Values are ordered; the first is the default meaning.
- `english_phrases`: common English phrases translated as a unit to preserve a usable Nepali expression.
- `metadata`: schema version, source notes, and review status.

The English and Roman dictionaries may contain the same Latin key when their outputs differ by intent. For example, Roman mode maps `school` to `स्कूल` by sound; English mode maps it to `विद्यालय` by meaning. Keep those mappings in their separate sections.

## Adding or changing an entry

1. Edit the relevant mapping in `lexicon.v1.json`; use lowercase keys and Nepali Unicode values.
2. Put pronunciation spellings in `romanized_words`; put meaning-based translations in `english_words` or `english_phrases`.
3. Preserve unknown source words in English mode. Do not silently invent a translation for an unlisted word.
4. Add or update an API example in `backend/api/tests.py` for every user-visible change. Have a fluent Nepali speaker review new semantic translations before describing them as reliable.
5. Keep `schema_version` at `1` for compatible data edits. Increment it only when the JSON structure changes and the loader is updated.

## Provenance and limits

The current starter lexicon is maintained in this project. It does not bundle an external dictionary or translation corpus, and most entries still need review by a fluent Nepali speaker. English coverage is deliberately limited; unknown words are left in their original spelling and reported by the API. This is a dictionary-based helper, not a general-purpose machine translation system.
