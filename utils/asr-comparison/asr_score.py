"""生成器の原稿と認識器の生の確定文を、日本語の文字単位で照合する。"""

import unicodedata


def normalized(text: str) -> str:
    """幅などをNFKCで統一し、空白とUnicodeの句読点だけを除く。読みや漢字は変換しない。"""
    return "".join(
        c
        for c in unicodedata.normalize("NFKC", text)
        if not c.isspace() and not unicodedata.category(c).startswith("P")
    )


def score(reference: str, transcript: str) -> dict:
    """最小編集距離と内訳を返す。同距離では一致・置換、削除、挿入の順を優先する。"""
    source, target = normalized(reference), normalized(transcript)
    if not source:
        raise ValueError("正規化後の正解文が空")
    # 各セルは距離、置換数、削除数、挿入数。空の認識文も通常どおり全文脱落となる。
    previous = [(j, 0, 0, j) for j in range(len(target) + 1)]
    for i, char in enumerate(source, 1):
        row = [(i, 0, i, 0)]
        for j, actual in enumerate(target, 1):
            d, s, drops, adds = previous[j - 1]
            change = int(char != actual)
            diagonal = (d + change, s + change, drops, adds)
            d, s, drops, adds = previous[j]
            deletion = (d + 1, s, drops + 1, adds)
            d, s, drops, adds = row[-1]
            insertion = (d + 1, s, drops, adds + 1)
            row.append(min((diagonal, deletion, insertion), key=lambda cell: cell[0]))
        previous = row
    errors, substitutions, deletions, insertions = previous[-1]
    return {
        "characters": len(source),
        "substitutions": substitutions,
        "deletions": deletions,
        "insertions": insertions,
        "cer": errors / len(source),
    }
