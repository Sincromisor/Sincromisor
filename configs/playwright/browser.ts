/** 通常・CSS・RTCの試験で共有するChromeの起動設定。OS側の更新とサンドボックスによる保護を使う。 */
export const browserTestUse = {
	channel: "chrome",
	launchOptions: { chromiumSandbox: true },
};
