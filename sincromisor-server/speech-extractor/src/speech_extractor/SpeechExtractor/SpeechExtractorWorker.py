# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""接続のPCM受信・VAD・送信を進め、休止時の終端推論だけを独立して待つ。"""

import asyncio
import logging
import time
from dataclasses import dataclass
from functools import partial
from pathlib import Path

import numpy as np
from fastapi import WebSocket
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorResult
from speech_extractor.endpoint_models import EndpointModels, VadMemory
from speech_extractor.model_assets import DEFAULT_MODEL_DIR
from speech_extractor.model_execution import ModelExecution
from speech_extractor.turn_state import TurnState
from speech_extractor.vad_onset import DEFAULT_VAD_ONSET, VadOnsetConfig


@dataclass(frozen=True)
class TurnPrediction:
    """推論が見た音声位置と結果。失敗は未完了とは別の状態で返す。"""

    token: tuple[int, int]
    probability: float | None
    # 推論待ちを含む所要時間（ms）と単調時計上の完了時刻（秒）。
    elapsed_ms: float
    completed_at: float


class SpeechExtractorWorker:
    """共有モデルを借り、接続固有のVAD履歴・PCM・発話状態を所有する。"""

    models: EndpointModels
    vad_execution: ModelExecution
    turn_execution: ModelExecution

    def __init__(
        self,
        session_id: str,
        voice_channels: int = 1,
        voice_sampling_rate: int = 16000,
        *,
        start_speech_id: int = 0,
        sequence_offset: int = 0,
    ) -> None:
        """入力形式を確認し、接続の採番起点と新しいVAD履歴を保持する。"""
        if voice_channels != 1 or voice_sampling_rate != 16000:
            raise ValueError("Extractor requires 16kHz mono PCM")
        self.session_id = session_id
        self.start_speech_id = start_speech_id
        self.sequence_offset = sequence_offset
        self.logger = logging.getLogger("sincro.SpeechExtractorWorker")
        self.memory = VadMemory()
        self.pending: asyncio.Task[TurnPrediction] | None = None

    @classmethod
    def setup_model(cls, directory: Path = DEFAULT_MODEL_DIR) -> None:
        """起動時にモデルを先にロードする。失敗したサービスを準備完了にしない。"""
        cls.models = EndpointModels(directory)
        cls.vad_execution = ModelExecution("speech-vad")
        cls.turn_execution = ModelExecution("speech-turn")

    @classmethod
    def close_model(cls) -> None:
        """接続タスク停止後、開始済み推論を回収してから共有モデルを解放する。"""
        cls.vad_execution.close()
        cls.turn_execution.close()
        del cls.models

    async def extract(
        self,
        ws: WebSocket,
        max_silence_ms: int = 600,
        diagnostic: WebSocketDiagnostics | None = None,
        *,
        vad_onset: VadOnsetConfig = DEFAULT_VAD_ONSET,
    ) -> None:
        """指定したVAD開始条件で受信・状態更新・送信を行い、失敗時は接続の全タスクを終了する。"""
        self.diagnostic = diagnostic or WebSocketDiagnostics(self.logger)
        self.diagnostic.ids = {"session_id": self.session_id}
        state = TurnState(
            self.session_id,
            max_silence_ms,
            start_speech_id=self.start_speech_id,
            sequence_offset=self.sequence_offset,
            vad_onset=vad_onset,
        )
        # 通常20ms入力を最大2秒、送信は最大32区間。過負荷で音声を捨てず接続を失敗させる。
        incoming: asyncio.Queue[bytes] = asyncio.Queue(maxsize=100)
        outgoing: asyncio.Queue[SpeechExtractorResult] = asyncio.Queue(maxsize=32)
        try:
            async with asyncio.TaskGroup() as group:
                group.create_task(self._receive(ws, incoming))
                group.create_task(self._send(ws, outgoing))
                group.create_task(self._consume(incoming, outgoing, state))
        finally:
            if self.pending is not None:
                self.pending.cancel()
                await asyncio.gather(self.pending, return_exceptions=True)
                self.pending = None

    async def _receive(self, ws: WebSocket, incoming: asyncio.Queue[bytes]) -> None:
        """RTCの20ms・s16leフレームだけを受理する。異常な大容量入力を蓄積しない。"""
        while True:
            with self.diagnostic.operation("receive"):
                frame = await ws.receive_bytes()
            with self.diagnostic.operation("decode"):
                if len(frame) != 640:
                    raise ValueError("Extractor PCM frame must contain 640 bytes")
                incoming.put_nowait(frame)
            # モックや溜まったWebSocket入力でも状態更新側を飢餓にしない。
            await asyncio.sleep(0)

    async def _send(
        self, ws: WebSocket, outgoing: asyncio.Queue[SpeechExtractorResult]
    ) -> None:
        """キュー順に差分を送る。遅い接続が音声処理を無制限に停止させないよう期限を設ける。"""
        while True:
            result = await outgoing.get()
            self.diagnostic.ids.update(
                speech_id=result.speech_id, sequence_id=result.sequence_id
            )
            with self.diagnostic.operation("send"):
                async with asyncio.timeout(5):
                    await ws.send_bytes(result.to_msgpack())

    async def _consume(
        self,
        incoming: asyncio.Queue[bytes],
        outgoing: asyncio.Queue[SpeechExtractorResult],
        state: TurnState,
    ) -> None:
        """20ms入力を欠落なく32msへ組み直す。

        終端推論の完了時に未分類の端数（32ms未満）があれば、その端数がVADを通過する
        最初の32ms境界までだけ採用を保留する。160ms整列は待たず、確定時に残る新しい
        端数は次発話の入力として保持する。
        """
        with self.diagnostic.operation("process"):
            remainder = np.empty(0, dtype=np.int16)
            # 完了済み推論を観測した時点で未分類だった端数の末尾サンプル位置。
            # state.position がこの位置に達すれば、推論完了前に届いていた全PCMのVAD判定が完了する。
            confirmation_target: int | None = None
            # incoming.get() を推論完了待ちと共有するタスク。フレーム取りこぼしを防ぐため
            # 推論側が先に終わってもキャンセルせず次回反復で再利用し、終了時だけ回収する。
            next_frame_task: asyncio.Task[bytes] | None = None
            try:
                while True:
                    if (
                        incoming.empty()
                        and self.pending is not None
                        and not self.pending.done()
                    ):
                        if next_frame_task is None:
                            next_frame_task = asyncio.create_task(incoming.get())
                        raw_frame, next_frame_task = await self._wait_frame_or_pending(
                            next_frame_task, self.pending
                        )
                        if raw_frame is None:
                            if incoming.empty():
                                confirmation_target = self._evaluate_endpoint(
                                    state, outgoing, remainder.size, confirmation_target
                                )
                            continue
                    elif next_frame_task is not None:
                        raw_frame = await next_frame_task
                        next_frame_task = None
                    else:
                        raw_frame = await incoming.get()
                    frame = np.frombuffer(raw_frame, dtype="<i2")
                    remainder = np.concatenate((remainder, frame))
                    while remainder.size >= 512:
                        pcm, remainder = remainder[:512].copy(), remainder[512:]
                        probability = await self.vad_execution.run(
                            partial(self.models.speech_probability, pcm, self.memory)
                        )
                        packet = state.feed(pcm, probability)
                        if packet is not None:
                            outgoing.put_nowait(packet)
                        if state.active and state.silence >= state.MAX_SILENCE:
                            self._finish(state, outgoing, "silence_limit")
                            confirmation_target = None
                    if incoming.empty():
                        confirmation_target = self._evaluate_endpoint(
                            state, outgoing, remainder.size, confirmation_target
                        )
            finally:
                if next_frame_task is not None:
                    next_frame_task.cancel()
                    await asyncio.gather(next_frame_task, return_exceptions=True)

    async def _wait_frame_or_pending(
        self,
        next_frame_task: asyncio.Task[bytes],
        pending_task: asyncio.Task[TurnPrediction],
    ) -> tuple[bytes | None, asyncio.Task[bytes] | None]:
        """次の20msフレーム到着と未完了の終端推論の完了を同時に待つ。

        タスクの生成とキャンセル時の回収は呼び出し元（_consume）が所有する。
        """
        done, _ = await asyncio.wait(
            {next_frame_task, pending_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if next_frame_task in done:
            return next_frame_task.result(), None
        return None, next_frame_task

    def _evaluate_endpoint(
        self,
        state: TurnState,
        outgoing: asyncio.Queue[SpeechExtractorResult],
        remainder_size: int,
        confirmation_target: int | None,
    ) -> int | None:
        """受信済み端数のVAD通過を確認できた時点だけ推論結果の採用を許可する。"""
        allow_confirmation = True
        if self.pending is not None and self.pending.done():
            if confirmation_target is None and remainder_size > 0:
                confirmation_target = state.position + remainder_size
            allow_confirmation = (
                confirmation_target is None or state.position >= confirmation_target
            )
        self._endpoint(state, outgoing, allow_confirmation=allow_confirmation)
        if self.pending is None or not self.pending.done():
            return None
        return confirmation_target

    def _endpoint(
        self,
        state: TurnState,
        outgoing: asyncio.Queue[SpeechExtractorResult],
        *,
        allow_confirmation: bool = True,
    ) -> None:
        """結果採用、無音上限、次推論の順に判断する。発話状態の更新はこのイベントループだけが行う。"""
        reason: str | None = None
        prediction: TurnPrediction | None = None
        if allow_confirmation and self.pending is not None and self.pending.done():
            prediction = self.pending.result()
            self.pending = None
            accepted = state.accepts(prediction.token)
            self.logger.info(
                "Turn inference completed",
                extra={
                    "event": "turn_inference",
                    "session_id": self.session_id,
                    "speech_id": prediction.token[0],
                    "sample_offset": state.position,
                    "accepted": accepted,
                    "probability": prediction.probability,
                    "elapsed_ms": prediction.elapsed_ms,
                },
            )
            if accepted:
                if prediction.probability is None:
                    reason = "inference_failed"
                elif prediction.probability > 0.5:
                    reason = "model_complete"
        if state.active and state.silence >= state.MAX_SILENCE:
            reason = "silence_limit"
        if reason is not None:
            self._finish(state, outgoing, reason, prediction)
        # 古い実行中要求も1接続1件まで。再開後の候補は完了回収後に投入する。
        if self.pending is None:
            candidate = state.candidate()
            if candidate is not None:
                token, audio = candidate
                self.pending = asyncio.create_task(self._predict(token, audio))

    def _finish(
        self,
        state: TurnState,
        outgoing: asyncio.Queue[SpeechExtractorResult],
        reason: str,
        prediction: TurnPrediction | None = None,
    ) -> None:
        """確定前の無音長、VAD陽性PCMの集計、推論所要時間・端数検証待ちを記録する。"""
        # 無音上限による確定では推論を採用しないため、両時間は None とする。
        inference_ms = alignment_ms = None
        if prediction is not None and reason in {"model_complete", "inference_failed"}:
            confirmed_at = time.monotonic()
            inference_ms = prediction.elapsed_ms
            alignment_ms = max(0.0, (confirmed_at - prediction.completed_at) * 1000)
        self.logger.info(
            "Speech endpoint confirmed",
            extra={
                "event": "speech_endpoint",
                "session_id": self.session_id,
                "speech_id": state.result.speech_id,
                "sample_offset": state.position,
                "reason": reason,
                "silence_samples": state.silence,
                "silence_ms": state.silence / state.SAMPLE_RATE * 1000,
                "turn_inference_ms": inference_ms,
                "alignment_wait_ms": alignment_ms,
                **state.vad_metrics.log_fields(),
            },
        )
        outgoing.put_nowait(state.finish())

    async def _predict(
        self, token: tuple[int, int], audio: np.ndarray
    ) -> TurnPrediction:
        """Smart Turnだけの失敗は既存相当の無音確定へ縮退する。VADの失敗は伝播させる。"""
        started = time.monotonic()
        try:
            probability = await self.turn_execution.run(
                lambda: self.models.completion_probability(audio)
            )
        except Exception as error:  # noqa: BLE001  # reason: 外部推論境界の失敗を観測し、音声継続を無期限に待たせない。
            self.logger.warning(
                "Turn inference failed",
                extra={
                    "event": "turn_inference_failed",
                    "session_id": self.session_id,
                    "error_type": type(error).__name__,
                },
            )
            probability = None
        completed_at = time.monotonic()
        return TurnPrediction(
            token, probability, (completed_at - started) * 1000, completed_at
        )
