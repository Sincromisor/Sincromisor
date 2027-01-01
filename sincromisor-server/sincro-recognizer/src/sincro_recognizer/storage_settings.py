"""CPUとGPUで共通の録音保存設定を検証し、保存先があるときだけ実行器を作る。"""

from argparse import ArgumentParser
from collections.abc import Callable
from typing import TYPE_CHECKING, Literal, Self

from pydantic import ConfigDict, model_validator
from sincro_config import SincromisorArgumentParser

if TYPE_CHECKING:
    from .recognition_storage import RecognitionStorage
    from .recognizer_s3_client import SpeechRecognizerS3Client


class StorageSettings(SincromisorArgumentParser):
    """空欄は従来の保存先設定を使う。明示した保存先は起動時に検査する。"""

    # 保存先の検証エラーに同じ起動引数の認証情報を含めない。
    model_config = ConfigDict(hide_input_in_errors=True)
    storage: Literal["", "off", "local", "s3", "both"] = ""
    voice_log_dir: str | None
    s3_access_key: str | None
    s3_secret_key: str | None

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """配布時の環境変数と直接起動の引数を同じ設定へ変換する。"""
        super().set_args(parser)
        cls.add_argument(
            parser,
            "--storage",
            "SINCRO_RECOGNIZER_STORAGE",
            "録音と認識結果の保存先",
            "",
        )
        cls.add_argument(
            parser, "--voice-log-dir", "SINCRO_RECOGNIZER_VOICE_LOG_DIR", "録音の保存先"
        )
        cls.add_argument(
            parser, "--s3-access-key", "SINCRO_S3_ACCESS_KEY", "S3アクセスキー"
        )
        cls.add_argument(
            parser, "--s3-secret-key", "SINCRO_S3_SECRET_KEY", "S3シークレットキー"
        )

    @model_validator(mode="after")
    def validate_destinations(self) -> Self:
        """指定された保存先の設定不足を、認識を始める前に通知する。"""
        if self.storage in ("local", "both") and not (self.voice_log_dir or "").strip():
            raise ValueError("Local storage requires SINCRO_RECOGNIZER_VOICE_LOG_DIR")
        if self.storage in ("s3", "both") and not (
            self.s3_access_key and self.s3_secret_key
        ):
            raise ValueError("S3 storage requires S3 credentials")
        return self


def create_storage(
    settings: StorageSettings, create_s3: Callable[[], SpeechRecognizerS3Client | None]
) -> RecognitionStorage | None:
    """保存しない場合は実行器にNoneを渡し、確定音声の予約とコピーも省く。"""
    from .recognition_storage import RecognitionStorage
    from .recognition_storage_writer import RecognitionStorageWriter

    local = (
        None if settings.storage in ("off", "s3") else settings.voice_log_dir or None
    )
    use_s3 = (
        settings.storage not in ("off", "local")
        and settings.s3_access_key
        and settings.s3_secret_key
    )
    if not local and not use_s3:
        return None
    return RecognitionStorage(
        RecognitionStorageWriter(local, create_s3 if use_s3 else None)
    )
