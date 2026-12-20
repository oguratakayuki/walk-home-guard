package io.github.oguratakayuki.walkhomeguard;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Spike #25 の案 A を JavaScript から使うための、小さな Capacitor のプラグイン。
 * - setKeepVisible({ enabled })：画面を消しても WebView を止めないか（KeepVisibleWebView）
 * - "windowVisibility" イベント：画面が本当に見える・見えなくなった（{ visible }）
 */
@CapacitorPlugin(name = "WebViewVisibility")
public class WebViewVisibilityPlugin extends Plugin {

    @Override
    public void load() {
        KeepVisibleWebView.listener = (visible) -> {
            JSObject data = new JSObject();
            data.put("visible", visible);
            notifyListeners("windowVisibility", data);
        };
    }

    @PluginMethod
    public void setKeepVisible(PluginCall call) {
        KeepVisibleWebView.keepVisible = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }
}
