package io.github.oguratakayuki.walkhomeguard;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // このアプリだけのプラグインは、super.onCreate（Capacitor の準備）の前に登録する
        registerPlugin(WebViewVisibilityPlugin.class);
        registerPlugin(EnvironmentSensorsPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
