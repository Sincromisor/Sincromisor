package pipeline

import (
	"errors"
	"time"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// 世代内pipelineの処理順は、ブラウザーPCM、抽出、認識、文章処理、合成音声出力である。
// 各ループは1世代のcontextに属し、処理中の項目を同じ段階では再試行しない。
func (c *Coordinator) pcmLoop(work *generationWork, extractor ExtractorClient) {
	for {
		frame, ok := work.input.pop(work.ctx)
		if !ok {
			return
		}
		if err := extractor.SendPCM(work.ctx, frame); err != nil {
			c.runtimeFailure(work, pclient.ServiceExtractor, "send_pcm", "write_failed")
			return
		}
	}
}

// extractorLoop は全抽出入力を順序検証して世代の保留へ渡す。認識への送信待ちは
// recognitionSendLoopが所有するため、ここでは次の差分も受信して未送信分を結合できる。
func (c *Coordinator) extractorLoop(work *generationWork, extractor ExtractorClient) {
	for {
		select {
		case <-work.ctx.Done():
			return
		case value, ok := <-extractor.Results():
			if !ok {
				return
			}
			_, current, err := c.acceptExtraction(work.number, work.conv, value)
			if !current {
				continue
			}
			if err != nil {
				c.runtimeFailure(work, pclient.ServiceExtractor, "validate_extraction", "invalid_data", "speech_id", value.SpeechID, "sequence_id", value.SequenceID)
				return
			}
		}
	}
}

// recognizerLoop は実送信要求だけを照合し、受理で次の送信を起こしてから表示を更新する。
// 確定結果だけを履歴と文章処理へ渡し、暫定は同じメッセージの更新に使う。
func (c *Coordinator) recognizerLoop(work *generationWork, recognizer RecognizerClient, processor ProcessorClient) {
	for {
		select {
		case <-work.ctx.Done():
			return
		case value, ok := <-recognizer.Results():
			if !ok {
				return
			}
			if !c.isCurrentGeneration(work.number, pclient.ServiceRecognizer) {
				continue
			}
			if _, err := work.conv.acceptRecognition(value); err != nil {
				c.runtimeFailure(work, pclient.ServiceRecognizer, "validate_recognition", "invalid_data", "speech_id", value.SpeechID)
				return
			}
			// 段階ログは照合用IDと完了状態だけを保持する。認識、会話、音声の内容を
			// 運用ログへ入れてはならない。
			c.logger.Info("pipeline stage reached",
				"stage", "recognizer_result_received", "session_id", value.SessionID,
				"speech_id", value.SpeechID, "confirmed", value.Confirmed)
			message := work.conv.recognitionMessage(value)
			if message.MessageID == "" {
				c.runtimeFailure(work, pclient.ServiceRecognizer, "recognition_message", "invalid_data", "speech_id", value.SpeechID)
				return
			}
			// 新規ユーザー発話を確定履歴・下流へ流す前に、進行中の旧応答を割り込み停止させる。
			c.maybeTriggerBargeIn(work, value, message.Message)
			history, accepted, err := c.publishText(work.number, pclient.ServiceRecognizer, message, value.Confirmed)
			if err != nil {
				c.runtimeFailure(work, pclient.ServiceRecognizer, "publish_text", "backpressure_timeout", "speech_id", value.SpeechID)
				return
			}
			// 暫定認識は表示だけを更新する。文章処理は確定にしか応答しないため、
			// 履歴の複製・転送や、解放契機のない照合用要求を作らない。
			if !accepted || !value.Confirmed || work.ctx.Err() != nil {
				continue
			}
			work.attemptID++
			request := protocol.ProcessorRequest{
				AttemptID: work.attemptID,
				SessionID: value.SessionID, SequenceID: value.SequenceID, Confirmed: value.Confirmed,
				History: protocol.ChatHistory{Messages: history}, RequestMessage: message,
			}
			c.mu.Lock()
			if work.known == nil {
				work.known = make(map[int64]*attemptState)
			}
			work.known[request.AttemptID] = &attemptState{speechID: message.SpeechID}
			work.conv.rememberRequest(request)
			c.mu.Unlock()
			if err := processor.SendRequest(work.ctx, request); err != nil {
				c.runtimeFailure(work, pclient.ServiceProcessor, "send_request", "write_failed", "speech_id", value.SpeechID)
				return
			}
			c.logger.Info("pipeline stage reached",
				"stage", "processor_request_sent", "session_id", request.SessionID,
				"sequence_id", request.SequenceID, "confirmed", request.Confirmed)
		}
	}
}

func (c *Coordinator) processorLoop(work *generationWork, processor ProcessorClient, synth SynthesizerClient) {
	for {
		select {
		case <-work.ctx.Done():
			return
		case value, ok := <-processor.Results():
			if !ok {
				return
			}
			if !c.isCurrentGeneration(work.number, pclient.ServiceProcessor) {
				continue
			}
			if c.IsCancelled(work.number, value.ResponseMessage.SpeechID, value.AttemptID) {
				c.logCancelledDrop(pclient.ServiceProcessor, value.ResponseMessage.SpeechID, value.AttemptID)
				continue
			}
			_, final, err := work.conv.validateProcessor(value)
			if err != nil {
				if c.IsCancelled(work.number, value.ResponseMessage.SpeechID, value.AttemptID) {
					continue
				}
				c.runtimeFailure(work, pclient.ServiceProcessor, "validate_processor", "invalid_data", "speech_id", value.ResponseMessage.SpeechID)
				return
			}
			c.logger.Info("pipeline stage reached",
				"stage", "processor_result_received", "session_id", value.SessionID,
				"sequence_id", value.SequenceID, "confirmed", value.Confirmed,
				"end_of_response", value.EndOfResponse,
				"voice_text_present", value.VoiceText != nil && *value.VoiceText != "")
			_, accepted, err := c.publishProcessor(work.number, value, final)
			if err != nil {
				c.runtimeFailure(work, pclient.ServiceProcessor, "publish_text", "backpressure_timeout", "speech_id", value.ResponseMessage.SpeechID)
				return
			}
			if !accepted || work.ctx.Err() != nil {
				continue
			}
			if c.prepareSynthesis(work, value, final) {
				if err = synth.SendResult(work.ctx, value); err != nil {
					c.runtimeFailure(work, pclient.ServiceSynthesizer, "send_synthesis", "write_failed", "speech_id", value.ResponseMessage.SpeechID)
					return
				}
				work.synthesisSent++
			}
		}
	}
}

func (c *Coordinator) synthLoop(work *generationWork, synth SynthesizerClient) {
	for {
		select {
		case <-work.ctx.Done():
			return
		case value, ok := <-synth.Results():
			if !ok {
				return
			}
			if !c.isCurrentGeneration(work.number, pclient.ServiceSynthesizer) {
				continue
			}
			cancelled := c.IsCancelled(work.number, value.SpeechID, value.AttemptID)
			if value.Cancelled && !cancelled {
				c.runtimeFailure(work, pclient.ServiceSynthesizer, "validate_synthesis", "invalid_data", "speech_id", value.SpeechID)
				return
			}
			if cancelled {
				if value.Final {
					c.acceptSynthesisResult(work)
					c.finishSynthesis(work, value.AttemptID)
				}
				c.logCancelledDrop(pclient.ServiceSynthesizer, value.SpeechID, value.AttemptID)
				continue
			}
			c.logger.Info("pipeline stage reached",
				"stage", "synthesizer_result_received", "session_id", c.sessionID,
				"speech_id", value.SpeechID, "confirmed", value.Final, "request_id", value.RequestID, "chunk_sequence", value.Sequence)
			if err := c.publishSynth(work.number, value); err != nil {
				c.runtimeFailure(work, pclient.ServiceSynthesizer, "publish_audio", "backpressure_timeout", "speech_id", value.SpeechID)
				return
			}
			// 出力キューへの公開後に未完了試行から外し、knownとsynthOutの間の観測隙間をなくす。
			if value.Final {
				c.acceptSynthesisResult(work)
				c.finishSynthesis(work, value.AttemptID)
			}
		}
	}
}

// acceptSynthesisResult は世代判定と受理件数を同じ境界で確定し、遅着を別に数える。
func (c *Coordinator) acceptSynthesisResult(work *generationWork) bool {
	c.mu.Lock()
	current := c.runningGenerationLocked(work.number)
	if current {
		work.synthesisReceived++
	}
	c.mu.Unlock()
	if !current {
		c.recordStaleDrop(pclient.ServiceSynthesizer)
	}
	return current
}

// publishText は文字キューへの受理と確定履歴への追加を同じ順序で行う。
// 確定認識ではその時点の要求履歴を返す。旧世代の破棄は accepted=false として次段にも伝える。
func (c *Coordinator) publishText(generation uint64, service pclient.Service, message protocol.ChatMessage, confirmed bool) (history []protocol.ChatMessage, accepted bool, err error) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	accepted, err = enqueueOutputLocked(c, service, c.textOut, Output[protocol.ChatMessage]{Generation: generation, Value: message, Confirmed: confirmed})
	if !accepted || !confirmed {
		return nil, accepted, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.history = append(c.history, message)
	if service == pclient.ServiceRecognizer {
		history = cloneMessages(c.history)
	}
	return history, true, nil
}

func (c *Coordinator) publishSynth(generation uint64, value protocol.SynthesizerChunk) error {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	if c.IsCancelled(generation, value.SpeechID, value.AttemptID) {
		c.logCancelledDrop(pclient.ServiceSynthesizer, value.SpeechID, value.AttemptID)
		return nil
	}
	_, err := enqueueOutputLocked(c, pclient.ServiceSynthesizer, c.synthOut, Output[protocol.SynthesizerChunk]{Generation: generation, Value: value})
	return err
}

// enqueueOutputLocked は呼び出し元が出力ロックを持つ間だけ、その世代のキューへ送る。
// 再初期化の予約で待機を解除する。すでに送信できた結果は、同じロックで世代を進める前に確定する。
func enqueueOutputLocked[T any](c *Coordinator, service pclient.Service, target chan Output[T], value Output[T]) (bool, error) {
	c.mu.Lock()
	if !c.runningGenerationLocked(value.Generation) {
		c.mu.Unlock()
		c.recordStaleDrop(service)
		return false, nil
	}
	ctx := c.work.ctx
	c.mu.Unlock()
	timeout := c.wait(ctx, outputBackpressure)
	retry := time.NewTicker(2 * time.Millisecond)
	defer retry.Stop()
	for {
		c.mu.Lock()
		current := c.runningGenerationLocked(value.Generation)
		c.mu.Unlock()
		if !current {
			c.recordStaleDrop(service)
			return false, nil
		}
		if outputCancelled(c, value) {
			return false, nil
		}
		select {
		case target <- value:
			c.signalOutput(service)
			return true, nil
		default:
		}
		// キュー待ちの間は取消・世代更新が出力境界を取得できるようにする。
		c.outputMu.Unlock()
		var err error
		select {
		case <-timeout:
			err = errors.New("pipeline output backpressure timeout")
		case <-ctx.Done():
			err = ErrClosed
		case <-retry.C:
		}
		c.outputMu.Lock()
		if err != nil {
			return false, err
		}
	}
}

func outputCancelled[T any](c *Coordinator, value Output[T]) bool {
	switch item := any(value.Value).(type) {
	case protocol.SynthesizerChunk:
		return c.IsCancelled(value.Generation, item.SpeechID, item.AttemptID)
	case protocol.ChatMessage:
		return item.MessageType != "user" && c.IsCancelled(value.Generation, item.SpeechID, value.AttemptID)
	default:
		return false
	}
}
