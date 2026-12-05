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


