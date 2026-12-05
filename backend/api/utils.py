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


