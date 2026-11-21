package client

import (
	"context"
	"errors"
	"net"
	"time"

	"github.com/coder/websocket"
)

// processorKeepalive は文章処理接続だけに付ける。受信の状態と番号はbaseClient.muで保護する。
type processorKeepalive struct {
	interval time.Duration
	timeout  time.Duration
	reading  bool
	readID   uint64
}

// readMessage は制御フレームを読める区間を記録する。復号と結果配送の間は読み取りが停止する。
func (c *baseClient) readMessage() (websocket.MessageType, []byte, error) {
	watch := c.keepalive
	if watch == nil {
		return c.conn.Read(c.lifetimeCtx)
	}
	c.mu.Lock()
	watch.readID++
	watch.reading = true
	c.mu.Unlock()

	kind, payload, err := c.conn.Read(c.lifetimeCtx)

	c.mu.Lock()
	watch.reading = false
	c.mu.Unlock()
	return kind, payload, err
}

// keepaliveLoop は接続ごとに一つのPingだけを待つ。応答はreadMessage中にライブラリが処理する。
// 結果の配送へ移った時点で検査は失効する。Pingを書いている最中に取り消すとライブラリが
// ソケットを閉じるため、失効した待機は応答、期限、接続終了のいずれかで回収する。
func (c *baseClient) keepaliveLoop() {
	watch := c.keepalive
	ticker := time.NewTicker(watch.interval)
	defer ticker.Stop()
	for {
		select {
		case <-c.lifetimeCtx.Done():
			return
		case <-ticker.C:
		}
		c.mu.Lock()
		reading, readID := watch.reading, watch.readID
		c.mu.Unlock()
		if !reading {
			continue
		}

		pingCtx, cancel := context.WithTimeout(c.lifetimeCtx, watch.timeout)
		err := c.conn.Ping(pingCtx)
		cancel()
		if errors.Is(err, net.ErrClosed) {
			return // Closeや相手切断は既存の受信・終了処理が扱う。
		}
		if err != nil && c.failKeepalive(readID, err) {
			return
		}
	}
}

// failKeepalive は同じ受信が継続中の場合だけ終了を確定する。
// 同期書き込みが進行中なら、従来の受信失敗と同様に書き込み側の原因判定を待つ。
func (c *baseClient) failKeepalive(readID uint64, err error) bool {
	c.mu.Lock()
	writeDone := c.writeDone
	c.mu.Unlock()
	if writeDone != nil {
		select {
		case <-writeDone:
		case <-c.lifetimeCtx.Done():
			return false
		}
	}
	c.mu.Lock()
	var cancel context.CancelFunc
	if c.keepalive.reading && c.keepalive.readID == readID && c.lifetimeCtx.Err() == nil {
		cancel = c.markTerminal("keepalive", EventReadFailed, err)
	}
	c.mu.Unlock()
	if cancel == nil {
		return false
	}
	cancel()
	return true
}
