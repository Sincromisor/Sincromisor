package translate

import "errors"

// 翻訳サービスおよびブリッジ境界で返す固定エラーコード。
const (
	CodeInvalidRequest        = "invalid_request"
	CodeTranslatorBusy        = "translator_busy"
	CodeEngineError           = "engine_error"
	CodeProtocolError         = "protocol_error"
	CodeTranslatorUnavailable = "translator_unavailable"
	CodeSessionTimeout        = "session_timeout"
)

// Error は翻訳ブリッジの失敗を固定エラーコードで分類する型付きエラー。
type Error struct {
	Code string
	Err  error
}

// Error は既存の契約とログに合わせ固定エラーコードを返す。
func (e *Error) Error() string {
	return e.Code
}

// Unwrap は原因エラーが存在する場合にその参照を返す。
func (e *Error) Unwrap() error {
	return e.Err
}

func newError(code string, err error) error {
	return &Error{Code: code, Err: err}
}

// IsCode は err の連鎖内に指定コードの translate.Error が含まれるかを判定する。
func IsCode(err error, code string) bool {
	var target *Error
	return errors.As(err, &target) && target.Code == code
}

// CodeOf は err から外部通知用の固定エラーコードを取り出し、未知コードは engine_error へ丸める。
func CodeOf(err error) string {
	var target *Error
	if !errors.As(err, &target) {
		return CodeEngineError
	}
	switch target.Code {
	case CodeInvalidRequest,
		CodeTranslatorBusy,
		CodeEngineError,
		CodeProtocolError,
		CodeTranslatorUnavailable,
		CodeSessionTimeout:
		return target.Code
	default:
		return CodeEngineError
	}
}
