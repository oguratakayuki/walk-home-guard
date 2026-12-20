package io.github.oguratakayuki.walkhomeguard;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/**
 * Spike #25 の案 A：画面を消しても、WebView に「見えている」と思わせ続ける WebView。
 *
 * 画面を消すと、Android は画面の部品に「見えなくなった」と伝える（onWindowVisibilityChanged）。
 * WebView はそれを受けてページを「隠れた」状態にし、約1分で JavaScript・タイマー・音の処理を止める
 * （方法 1b の実機の結果：画面オフの間の音は 3.3%）。keepVisible が true の間は、この知らせを
 * 「見えている」に置き換えて WebView に渡し、止められないようにする。
 *
 * 本当に見えているかは listener で別に知らせる（試験の記録で、画面オフの期間を分けるため）。
 * Capacitor の画面の部品（res/layout/capacitor_bridge_layout_main.xml）を、このクラスに差し替えて使う。
 */
public class KeepVisibleWebView extends CapacitorWebView {

    /** 画面が本当に見える・見えなくなったときに呼ばれる */
    public interface VisibilityListener {
        void onChanged(boolean visible);
    }

    /** true の間は、見えなくなっても WebView に伝えない。JavaScript から WebViewVisibilityPlugin で切り替える */
    static volatile boolean keepVisible = false;
    static volatile VisibilityListener listener = null;

    public KeepVisibleWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        VisibilityListener current = listener;
        if (current != null) current.onChanged(visibility == View.VISIBLE);
        super.onWindowVisibilityChanged(keepVisible ? View.VISIBLE : visibility);
    }
}
