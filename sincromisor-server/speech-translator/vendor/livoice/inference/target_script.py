"""Report characters in scripts unexpected for a translation target."""
import unicodedata


_SCRIPTS = {
    "hangul": ((0xAC00, 0xD7A3), (0x1100, 0x11FF), (0x3130, 0x318F)),
    "kana": ((0x3040, 0x309F), (0x30A0, 0x30FF), (0x31F0, 0x31FF)),
    "han": ((0x4E00, 0x9FFF), (0x3400, 0x4DBF), (0xF900, 0xFAFF)),
}
_UNEXPECTED = {
    "en": ("hangul", "kana", "han"), "eng": ("hangul", "kana", "han"),
    "zh": ("hangul", "kana"), "cmn": ("hangul", "kana"),
    "ja": ("hangul",), "jpn": ("hangul",),
    "ko": ("kana",), "kor": ("kana",),
}


def foreign_script_counts(text: str, target_language: str) -> dict[str, int]:
    """Count unexpected letters, preserving shared scripts and Latin acronyms."""
    unexpected = _UNEXPECTED.get(target_language.lower(), ())
    if not unexpected:
        return {}
    # Remove symbols before normalization can expand them into letters.
    text = "".join(" " if unicodedata.category(char)[0] in "PS" else char for char in text)
    counts: dict[str, int] = {}
    for char in unicodedata.normalize("NFKC", text):
        if char.isalpha():
            point = ord(char)
            for script in unexpected:
                if any(first <= point <= last for first, last in _SCRIPTS[script]):
                    counts[script] = counts.get(script, 0) + 1
    return counts
