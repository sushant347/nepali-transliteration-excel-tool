import json
import re
from functools import lru_cache
from pathlib import Path

from indic_transliteration import sanscript
from indic_transliteration.sanscript import transliterate

LEXICON_PATH = Path(__file__).resolve().parent / "data" / "lexicon.v1.json"


@lru_cache(maxsize=1)
def _load_lexicon():
    with LEXICON_PATH.open(encoding="utf-8") as lexicon_file:
        data = json.load(lexicon_file)
    if data.get("schema_version") != 1:
        raise ValueError(f"Unsupported lexicon schema in {LEXICON_PATH}")
    return data


_LEXICON = _load_lexicon()
CUSTOM_WORD_SUGGESTIONS = _LEXICON["romanized_words"]
ROMANIZED_PHRASE_TRANSLATIONS = _LEXICON["romanized_phrases"]
ENGLISH_WORD_TRANSLATIONS = _LEXICON["english_words"]
ENGLISH_PHRASE_TRANSLATIONS = _LEXICON["english_phrases"]

DIGIT_TRANSLATION = str.maketrans("0123456789", "०१२३४५६७८९")

def _normalize_override_key(text: str) -> str:
    normalized = re.sub(r"\s+", " ", (text or "").strip().lower())
    normalized = normalized.replace("/", " ")
    return re.sub(r"\s+", " ", normalized)


# ---------------------------------------------------------------------------
# Tokenisation helpers
# ---------------------------------------------------------------------------

def _split_tokens(text: str) -> list[str]:
    return re.findall(r"[A-Za-z]+|\d+|\s+|[^\w\s]+", text or "")


def _split_words(text: str) -> list[str]:
    return re.findall(r"[A-Za-z0-9]+(?:[./()-][A-Za-z0-9]+)*[.]?|\d+|\s+|[^\w\s]+", text or "")


def _normalize_devanagari_text(text: str) -> str:
    cleaned = (text or "").strip()
    if not cleaned:
        return ""

    # Normalize common split vowels into single characters
    cleaned = cleaned.replace("\u093e\u0947", "\u094b")  # ा + े -> ो
    cleaned = cleaned.replace("\u093e\u0948", "\u094c")  # ा + ै -> ौ
    cleaned = cleaned.replace("\u0947\u093e", "\u094b")  # े + ा -> ो
    cleaned = cleaned.replace("\u0948\u093e", "\u094c")  # ै + ा -> ौ

    # Remove terminal virama (halant) so common Nepali words render naturally.
    cleaned = re.sub(r"्(?=\s|$|\d)", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.translate(DIGIT_TRANSLATION)


def _unique_keep_order(values: list[str]) -> list[str]:
    seen: set[str] = set()
    unique = []
    for value in values:
        cleaned = (value or "").strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        unique.append(cleaned)
    return unique


# ---------------------------------------------------------------------------
# Word-by-word transliteration  (applies custom dict to EVERY token)
# ---------------------------------------------------------------------------

def _transliterate_word(word: str) -> str:
    """
    Transliterate a single Roman word to Devanagari, preferring the custom
    dictionary, then ITRANS, then HK.
    """
    low = word.lower()

    # Roman Nepali mode is sound-based. Semantic English meanings are handled
    # only by translate_english_to_nepali, never by this transliterator.
    # Exact romanized Nepali overrides take priority over the phonetic engine.
    if low in CUSTOM_WORD_SUGGESTIONS:
        return CUSTOM_WORD_SUGGESTIONS[low][0]

    # 2. Heuristic for common English-style phonetic patterns
    # In Nepali, 'w' and 'v' are both often 'व' (va/wa)
    # 'f' is 'फ' (pha)
    normalized_word = word.translate(str.maketrans({
        "w": "v", "W": "V", 
        "f": "ph", "F": "Ph",
    }))
    
    # Try ITRANS
    raw = transliterate(normalized_word, sanscript.ITRANS, sanscript.DEVANAGARI)
    normalized = _normalize_devanagari_text(raw)
    
    # 3. Strip any stray English letters
    cleaned = re.sub(r"[A-Za-z]", "", normalized)
    
    # If the library failed completely, try the original word with HK scheme
    if not cleaned or len(cleaned) < 1:
        raw = transliterate(word, sanscript.HK, sanscript.DEVANAGARI)
        cleaned = re.sub(r"[A-Za-z]", "", _normalize_devanagari_text(raw))

    return cleaned if cleaned else word


def _transliterate_with_dictionary(text: str) -> str:
    """Transliterate each token, applying custom dict per word."""
    phrase_overrides = ROMANIZED_PHRASE_TRANSLATIONS
    tokens = _split_words(text)
    output = []
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token.isspace() or not re.search(r"[A-Za-z0-9]", token):
            output.append(token)
            index += 1
            continue

        matched = False
        max_phrase_words = 6
        for phrase_length in range(max_phrase_words, 0, -1):
            cursor = index
            words: list[str] = []
            last_word_index = index

            while cursor < len(tokens) and len(words) < phrase_length:
                current = tokens[cursor]
                if current.isspace():
                    cursor += 1
                    continue

                if not re.search(r"[A-Za-z0-9]", current):
                    break

                words.append(current)
                last_word_index = cursor
                cursor += 1

            if len(words) != phrase_length:
                continue

            normalized_candidate = _normalize_override_key(" ".join(words))
            if normalized_candidate in phrase_overrides:
                output.append(phrase_overrides[normalized_candidate])
                index = last_word_index + 1
                matched = True
                break

        if matched:
            continue

        output.append(_transliterate_word(token))
        index += 1
    return "".join(output)


def roman_to_nepali(text: str) -> str:
    cleaned_text = " ".join((text or "").strip().split())
    if not cleaned_text:
        return ""
    transliterated = _transliterate_with_dictionary(cleaned_text)
    return _normalize_devanagari_text(transliterated)


def translate_english_to_nepali(text: str) -> tuple[str, list[str], int]:
    """Translate known English words/phrases and retain unknown source words."""
    original = text or ""
    if not original.strip():
        return "", [], 0

    tokens = re.findall(
        r"[A-Za-z]+(?:['’][A-Za-z]+)*|\d+|[\u0900-\u097F]+|\s+|[^\w\s]+",
        original,
    )
    output: list[str] = []
    untranslated: list[str] = []
    translated_count = 0
    word_pattern = re.compile(r"^[A-Za-z]+$")
    phrase_keys = sorted(ENGLISH_PHRASE_TRANSLATIONS, key=lambda phrase: len(phrase.split()), reverse=True)
    index = 0

    while index < len(tokens):
        token = tokens[index]
        if not word_pattern.fullmatch(token):
            output.append(token)
            index += 1
            continue

        matched = False
        for phrase in phrase_keys:
            expected_words = phrase.split()
            cursor = index
            collected: list[str] = []
            last_word_index = index
            while cursor < len(tokens) and len(collected) < len(expected_words):
                current = tokens[cursor]
                if current.isspace():
                    cursor += 1
                    continue
                if not word_pattern.fullmatch(current):
                    break
                collected.append(current.lower())
                last_word_index = cursor
                cursor += 1
            if collected == expected_words:
                output.append(ENGLISH_PHRASE_TRANSLATIONS[phrase])
                translated_count += len(expected_words)
                index = last_word_index + 1
                matched = True
                break
        if matched:
            continue

        translation_options = ENGLISH_WORD_TRANSLATIONS.get(token.lower())
        if translation_options:
            output.append(translation_options[0])
            translated_count += 1
        else:
            output.append(token)
            if token.lower() not in {word.lower() for word in untranslated}:
                untranslated.append(token)
        index += 1

    result = "".join(output)
    return result, untranslated, translated_count


# ---------------------------------------------------------------------------
# Suggestion-generation helpers
# ---------------------------------------------------------------------------

def _last_token(text: str) -> str:
    parts = (text or "").strip().split()
    if not parts:
        return ""
    return re.sub(r"^[^A-Za-z0-9]+|[^A-Za-z0-9]+$", "", parts[-1]).lower()


def replace_last_word(sentence: str, replacement: str) -> str:
    words = (sentence or "").split()
    if not words:
        return replacement
    # Unicode vowel marks in Devanagari are not always classified as `\w`;
    # use an explicit punctuation set so a final `े` is not duplicated.
    trailing_punctuation = re.search(r"[.,;:!?…।॥]+$", words[-1])
    suffix = trailing_punctuation.group(0) if trailing_punctuation else ""
    words[-1] = f"{replacement}{suffix}"
    return " ".join(words)


def _is_roman_text(text: str) -> bool:
    text_lower = (text or "").lower().strip()
    if not text_lower:
        return False
    ascii_letters = sum(1 for c in text_lower if ord(c) < 128 and c.isalpha())
    return ascii_letters > 0


def _token_variants(token: str) -> list[str]:
    variants = [token]
    consonant_endings = set("bcdfghjklmnpqrstvwxyz")
    if token and token[-1] in consonant_endings:
        variants.append(f"{token}a")
    if token.endswith("ee"):
        variants.append(f"{token[:-2]}i")
    elif token.endswith("i"):
        variants.append(f"{token[:-1]}ee")
    if token.endswith("oo"):
        variants.append(f"{token[:-2]}u")
    elif token.endswith("u"):
        variants.append(f"{token[:-1]}oo")
    return _unique_keep_order(variants)


def _transliteration_candidates(token: str) -> list[str]:
    roman_schemes = [sanscript.ITRANS, sanscript.HK]
    for scheme_name in ("OPTITRANS",):
        scheme = getattr(sanscript, scheme_name, None)
        if scheme and scheme not in roman_schemes:
            roman_schemes.append(scheme)

    candidates = []
    normalized_token = token.translate(str.maketrans({"w": "v", "W": "V", "f": "ph", "F": "Ph"}))

    if normalized_token.lower().endswith("rna"):
        normalized_token = normalized_token[:-3] + "rNa"

    for scheme in roman_schemes:
        for t in [token, normalized_token]:
            try:
                raw = transliterate(t, scheme, sanscript.DEVANAGARI)
                normalized = _normalize_devanagari_text(raw)
                # Only add if it didn't leave untranslated English artifacts (e.g., "w" or "v")
                if normalized and len(normalized) > 1 and not re.search(r"[A-Za-z]", normalized):
                    candidates.append(normalized)
            except Exception:
                continue
    return _unique_keep_order(candidates)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def build_sentence_suggestions(roman_text: str, transliterated_sentence: str, limit: int = 4) -> list[str]:
    """
    Generate suggestions for a (possibly multi-word) Roman input.

    Strategy:
      - The last typed word drives the suggestion variants.
      - But first we rebuild the full sentence using word-by-word custom-dict
        replacement, so mid-sentence words like "butwal" are also fixed.
    """
    normalized_phrase = re.sub(r"[^a-z0-9]+", " ", (roman_text or "").lower()).strip()
    if normalized_phrase in ROMANIZED_PHRASE_TRANSLATIONS:
        return [transliterated_sentence] if transliterated_sentence else []

    token = _last_token(roman_text)
    if not token:
        return [transliterated_sentence] if transliterated_sentence else []

    if len(token) < 2 or not _is_roman_text(token):
        return [transliterated_sentence] if transliterated_sentence else []

    # -----------------------------------------------------------------------
    # Re-transliterate the whole sentence word-by-word using the custom dict
    # so every word (not just the last) benefits from it.
    # -----------------------------------------------------------------------
    base_sentence = roman_to_nepali(roman_text)

    candidate_words: list[str] = []
    has_exact_dictionary_entry = token in CUSTOM_WORD_SUGGESTIONS

    for variant in _token_variants(token):
        if variant in CUSTOM_WORD_SUGGESTIONS:
            candidate_words.extend(CUSTOM_WORD_SUGGESTIONS[variant])

    # Prefix matches in custom suggestions (3+ chars)
    prefix_matches = []
    for dictionary_key, mapped_words in CUSTOM_WORD_SUGGESTIONS.items():
        if (
            not has_exact_dictionary_entry
            and dictionary_key.startswith(token)
            and len(token) >= 3
        ):
            candidate_words.extend(mapped_words)
            prefix_matches.extend(mapped_words)

    # Generate phonetic alternatives only when there is no exact dictionary
    # entry. Otherwise those alternatives can outrank a known correct form
    # (for example "butwal" -> "बुत्वल").
    if len(token) >= 3 and not has_exact_dictionary_entry:
        for variant in _token_variants(token):
            candidate_words.extend(_transliteration_candidates(variant))

    unique_words = _unique_keep_order(candidate_words)
    unique_words = [w for w in unique_words if w and len(w.strip()) > 1]

    suggestions: list[str] = []

    # Build full-sentence variants by swapping last word
    for word in unique_words:
        sentence = replace_last_word(base_sentence, word)
        if sentence and sentence not in suggestions:
            suggestions.append(sentence)

    # Always include the fully word-by-word transliterated sentence first
    if base_sentence and base_sentence not in suggestions:
        if prefix_matches and not has_exact_dictionary_entry:
            suggestions.append(base_sentence)
        else:
            suggestions.insert(0, base_sentence)

    # Also include the raw ITRANS result if it's different
    if transliterated_sentence and transliterated_sentence not in suggestions:
        suggestions.append(transliterated_sentence)

    return suggestions[:limit]
