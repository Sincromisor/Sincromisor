package pipeline

import (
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
			_, toDiscard, current, err := c.acceptExtraction(work.number, work.conv, value)
			if !current {
				continue
			}
			if err != nil {
				c.runtimeFailure(work, pclient.ServiceExtractor, "validate_extraction", "invalid_data", "speech_id", value.SpeechID, "sequence_id", value.SequenceID)
				return
			}
			if toDiscard != nil {
				_ = c.discardSpeculative(work, toDiscard, "speech_continued", true)
			}
		}
	}
}

// recognizerLoop は実送信要求だけを照合し、受理で次の送信を起こしてから表示を更新する。
// 休止待機タイマー・投機安全タイムアウト・attemptID採番・確定一致採用を単一ループで直列化する。
func (c *Coordinator) recognizerLoop(work *generationWork, recognizer RecognizerClient, processor ProcessorClient) {
	var pauseTimer, safetyTimer *time.Timer
	var pauseCh, safetyCh <-chan time.Time
	defer func() {
		stopTimer(pauseTimer, &pauseCh)
		stopTimer(safetyTimer, &safetyCh)
	}()
	for {
		select {
		case <-work.ctx.Done():
			return
		case <-work.pauseCancel:
			stopTimer(pauseTimer, &pauseCh)
		case <-pauseCh:
			pauseCh = nil
			if timeout, started := c.startSpeculativeAttempt(work, processor); started {
				resetTimer(&safetyTimer, &safetyCh, timeout)
			}
		case <-safetyCh:
			safetyCh = nil
			c.handleSafetyTimeout(work)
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
			if !accepted || work.ctx.Err() != nil {
				continue
			}
			if !value.Confirmed {
				if waitDur, ok := c.scheduleSpeculativeCandidate(work, value, message); ok {
					resetTimer(&pauseTimer, &pauseCh, waitDur)
				}
				continue
			}
			stopTimer(pauseTimer, &pauseCh)
			stopTimer(safetyTimer, &safetyCh)
			if message.Message == "" {
				if err := c.discardEmptyRecognition(work, value); err != nil {
					return
				}
				continue
			}
			adopted, adoptErr := c.tryAdoptSpeculativeOnConfirm(work, processor, message)
			if adoptErr != nil {
				return
			}
			if adopted {
				continue
			}
			if !c.sendConfirmedProcessorRequest(work, processor, value, message, history) {
				return
			}
		}
	}
}

func (c *Coordinator) sendConfirmedProcessorRequest(
	work *generationWork,
	processor ProcessorClient,
	value protocol.RecognizerResult,
	message protocol.ChatMessage,
	history []protocol.ChatMessage,
) bool {
	work.attemptID++
	request := protocol.ProcessorRequest{
		AttemptID:   work.attemptID,
		SessionID:   value.SessionID,
		SequenceID:  value.SequenceID,
		Confirmed:   value.Confirmed,
		SpeakerRole: c.speakerIdentity().Role,
		History:     protocol.ChatHistory{Messages: history}, RequestMessage: message,
	}
	c.mu.Lock()
	// 世代の有効性確認とリース登録を同じロック下で行う。
	if c.work != work || !c.runningGenerationLocked(work.number) {
		c.mu.Unlock()
		return false
	}
	if work.known == nil {
		work.known = make(map[int64]*attemptState)
	}
	work.known[request.AttemptID] = &attemptState{speechID: message.SpeechID}
	work.conv.rememberRequest(request)
	c.acquireConfirmedLeaseLocked(work, message.SpeechID, request.AttemptID)
	c.mu.Unlock()
	if err := processor.SendRequest(work.ctx, request); err != nil {
		c.releaseConfirmedLease(work, request.AttemptID, false)
		c.runtimeFailure(work, pclient.ServiceProcessor, "send_request", "write_failed", "speech_id", value.SpeechID)
		return false
	}
	c.logger.Info("pipeline stage reached",
		"stage", "processor_request_sent", "session_id", request.SessionID,
		"sequence_id", request.SequenceID, "confirmed", request.Confirmed)
	return true
}

func (c *Coordinator) processorLoop(work *generationWork, processor ProcessorClient, synth SynthesizerClient) {
	for {
		select {
		case <-work.ctx.Done():
			return
		case <-work.adoptReady:
			if !c.flushAdoptedSpeculative(work, synth) {
				return
			}
		case value, ok := <-processor.Results():
			if !ok {
				return
			}
			if !c.isCurrentGeneration(work.number, pclient.ServiceProcessor) {
				continue
			}
			if value.SpeculativeFailed {
				if !c.handleSpeculativeFailedFrame(work, value) {
					return
				}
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
			if !value.Confirmed && c.bufferSpeculativeResult(work, value, final) {
				continue
			}
			// 採用直後に後続チャンクが届いた場合も、保留分を先に解放して送出順序を守る。
			if !c.flushAdoptedSpeculative(work, synth) {
				return
			}
			if !c.deliverProcessorResult(work, synth, value, final) {
				return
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
// 確定認識ではその時点の要求履歴を返す。空の認識は字幕取り消しだけを配送する。
// 旧世代の破棄は accepted=false として次段にも伝える。
func (c *Coordinator) publishText(generation uint64, service pclient.Service, message protocol.ChatMessage, confirmed bool) (history []protocol.ChatMessage, accepted bool, err error) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	accepted, err = enqueueOutputLocked(c, service, c.textOut, Output[protocol.ChatMessage]{Generation: generation, Value: message, Confirmed: confirmed})
	if !accepted || !confirmed || (service == pclient.ServiceRecognizer && message.Message == "") {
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
