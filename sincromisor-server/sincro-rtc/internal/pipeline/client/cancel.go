package client

import (
	"context"
	"errors"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// SendCancel は応答生成の取消を要求する。
func (c *Processor) SendCancel(ctx context.Context, value protocol.PipelineCancelControl) error {
	return c.sendCancel(ctx, value)
}

// SendCommit は採用された投機的試行の会話履歴コミットをTextProcessorへ要求する。
func (c *Processor) SendCommit(ctx context.Context, value protocol.PipelineCommitControl) error {
	if value.SessionID != c.cfg.SessionID {
		return errors.New("commit session differs")
	}
	payload, err := protocol.EncodePipelineCommitControl(value)
	if err != nil {
		return err
	}
	return c.send(ctx, payload)
}

// SendCancel は合成枠の空きを待たず取消を送信する。
func (c *Synthesizer) SendCancel(ctx context.Context, value protocol.PipelineCancelControl) error {
	return c.sendCancel(ctx, value)
}

func (c *baseClient) sendCancel(ctx context.Context, value protocol.PipelineCancelControl) error {
	if value.SessionID != c.cfg.SessionID {
		return errors.New("cancel session differs")
	}
	payload, err := protocol.EncodePipelineCancelControl(value)
	if err != nil {
		return err
	}
	return c.send(ctx, payload)
}
