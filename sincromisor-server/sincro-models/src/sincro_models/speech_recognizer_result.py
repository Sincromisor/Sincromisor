"""認識文とモデル由来スコアをGo・文章処理・保存へ渡す境界モデル。"""

import json
from typing import Any

import msgpack
from pydantic import BaseModel


class SpeechRecognizerResult(BaseModel):
    """要求の識別情報を保持する。スコア欠測は0へ置換せずNoneで表す。"""

    # 会話IDは一つの接続内で固定し、発話IDはその確定まで維持する。
    session_id: str
    speech_id: int
    # 応答対象の抽出要求の通番。結合した差分の末尾を代表し、飛び番を許す。
    sequence_id: int
    # 抽出要求が持つ発話開始時刻（Unix秒）を変更せず返す。
    start_at: float
    # Trueは発話終端の確定文。Falseは現在までの全文仮説。
    confirmed: bool = False
    # ParakeetとTinyASRは欠測。終端記号を含む既存の二要素配列形式は維持する。
    result: list[tuple[str, float | None]]

    def result_text(self) -> str:
        """本文だけを得る。モデルの終端記号とスコアは字幕へ渡さない。"""
        return "".join(text for text, _score in self.result if text != "</s>")

    # reason: json.dumpsの公開キーワードをそのまま受け渡す境界。
    def to_json(self, dumps_opt: dict[str, Any] | None = None) -> str:
        """既存の保存用フィールド名を保ち、欠測スコアはJSON nullへ直列化する。"""
        # reason: JSONオプションはjson.dumpsのキーワードへ直接渡す外部ライブラリ境界。
        return json.dumps(
            {
                "session_id": self.session_id,
                "speech_id": self.speech_id,
                "sequence_id": self.sequence_id,
                "start_at": self.start_at,
                "confirmed": self.confirmed,
                "recognizedResult": self.result,
                "resultText": self.result_text(),
            },
            ensure_ascii=False,
            **(dumps_opt or {}),
        )

    def to_msgpack(self) -> bytes:
        """通信ではresultを維持し、欠測スコアをMessagePack nilへ変換する。"""
        pack = msgpack.packb(self.model_dump())
        if not isinstance(pack, bytes):
            raise TypeError("msgpack.packb returned non-bytes")
        return pack

    @classmethod
    def from_msgpack(cls, pack: bytes) -> SpeechRecognizerResult:
        """通信結果を復号し、型と必須項目を検証する。不正入力は例外を返す。"""
        return cls.model_validate(msgpack.unpackb(pack))
