package config

import "testing"

func TestTranslateConfig(t *testing.T) {
	args := append([]string{"--frontend-dir", t.TempDir()}, networkArgs(t)...)
	cfg, err := Load(args)
	if err != nil || cfg.Translate != (TranslateConfig{Mode: "off", Host: "127.0.0.1", Port: 8009}) {
		t.Fatal("default translate configuration", err)
	}
	t.Setenv("SINCRO_TRANSLATE_MODE", "auto")
	t.Setenv("SINCRO_TRANSLATOR_PORT", "9009")
	cfg, err = Load(append(args, "--translate-mode", "on"))
	if err != nil || cfg.Translate.Mode != "on" || cfg.Translate.Port != 9009 {
		t.Fatal("override translate configuration", err)
	}
	for _, flag := range []string{"--translate-mode=bad", "--translator-port=0", "--translator-host=http://bad"} {
		if _, err = Load(append(args, flag)); err == nil {
			t.Fatal("accepted", flag)
		}
	}
}
