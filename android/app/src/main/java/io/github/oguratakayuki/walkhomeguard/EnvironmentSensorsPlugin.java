package io.github.oguratakayuki.walkhomeguard;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.GnssStatus;
import android.location.LocationManager;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 気圧と、衛星の受かり方を JavaScript に渡すプラグイン（#185）。地下に入ったかの手がかりにする（#186）。
 * WebView（ブラウザの仕組み）からは、どちらも読めないため、Android のコードで読む。
 *
 * - available()：{ pressure, gnss } 端末にあるか
 * - start({ pressure, gnss })：読み始める。1秒に 1回まで、イベントで知らせる
 *   - "pressure"：{ tMs, hPa }
 *   - "gnss"：{ tMs, visible, used, meanCn0Used, maxCn0 }（見えている衛星の数・位置に使った衛星の数・
 *     使った衛星の受かる強さの平均と最大。単位は dB-Hz。地下では、数も強さも急に落ちる）
 * - stop()：止める
 *
 * 衛星の知らせは、位置を求めている（GPS が動いている）間だけ届く。位置の許可がなければ、gnss は始めない。
 * tMs は端末の時計（1970年からのミリ秒）。JavaScript の Date.now() と同じ時計で、計測の秒にそろえるのは JS の役目。
 */
@CapacitorPlugin(name = "EnvironmentSensors")
public class EnvironmentSensorsPlugin extends Plugin {

    /** 知らせの間隔（ミリ秒）。センサーはもっと速く届くことがあるので、ここで間引く */
    private static final long EVERY_MS = 1000;

    private SensorManager sensorManager;
    private LocationManager locationManager;
    private SensorEventListener pressureListener;
    private GnssStatus.Callback gnssCallback;
    private long lastPressureMs = 0;
    private long lastGnssMs = 0;

    @Override
    public void load() {
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        locationManager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
    }

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("pressure", pressureSensor() != null);
        result.put("gnss", locationManager != null);
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        // 2回続けて呼ばれても、前のものを止めてから始める（知らせが二重にならないように）
        stopAll();
        JSObject started = new JSObject();
        started.put("pressure", Boolean.TRUE.equals(call.getBoolean("pressure", true)) && startPressure());
        started.put("gnss", Boolean.TRUE.equals(call.getBoolean("gnss", true)) && startGnss());
        call.resolve(started);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopAll();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
    }

    private Sensor pressureSensor() {
        return sensorManager == null ? null : sensorManager.getDefaultSensor(Sensor.TYPE_PRESSURE);
    }

    private boolean startPressure() {
        Sensor sensor = pressureSensor();
        if (sensor == null) return false;
        lastPressureMs = 0;
        pressureListener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent event) {
                long now = System.currentTimeMillis();
                if (now - lastPressureMs < EVERY_MS) return;
                lastPressureMs = now;
                JSObject data = new JSObject();
                data.put("tMs", now);
                data.put("hPa", event.values[0]);
                notifyListeners("pressure", data);
            }

            @Override
            public void onAccuracyChanged(Sensor sensor, int accuracy) {}
        };
        // 1秒（1,000,000 マイクロ秒）ごとを頼む。端末はもっと速く送ることがある
        return sensorManager.registerListener(pressureListener, sensor, 1_000_000);
    }

    private boolean startGnss() {
        if (locationManager == null) return false;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        lastGnssMs = 0;
        gnssCallback = new GnssStatus.Callback() {
            @Override
            public void onSatelliteStatusChanged(GnssStatus status) {
                long now = System.currentTimeMillis();
                if (now - lastGnssMs < EVERY_MS) return;
                lastGnssMs = now;
                int used = 0;
                float sumUsed = 0;
                float max = 0;
                int count = status.getSatelliteCount();
                for (int i = 0; i < count; i++) {
                    float cn0 = status.getCn0DbHz(i);
                    if (cn0 > max) max = cn0;
                    if (status.usedInFix(i)) {
                        used++;
                        sumUsed += cn0;
                    }
                }
                JSObject data = new JSObject();
                data.put("tMs", now);
                data.put("visible", count);
                data.put("used", used);
                // 使った衛星がなければ -1（分からない）
                data.put("meanCn0Used", used == 0 ? -1 : sumUsed / used);
                data.put("maxCn0", max);
                notifyListeners("gnss", data);
            }
        };
        try {
            return locationManager.registerGnssStatusCallback(gnssCallback, new Handler(Looper.getMainLooper()));
        } catch (SecurityException e) {
            gnssCallback = null;
            return false;
        }
    }

    private void stopAll() {
        if (pressureListener != null && sensorManager != null) sensorManager.unregisterListener(pressureListener);
        pressureListener = null;
        if (gnssCallback != null && locationManager != null) locationManager.unregisterGnssStatusCallback(gnssCallback);
        gnssCallback = null;
    }
}
