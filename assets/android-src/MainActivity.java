package io.github.qq0f.ulak;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private volatile int safeTop = 0;
    private volatile int safeRight = 0;
    private volatile int safeBottom = 0;
    private volatile int safeLeft = 0;
    private volatile int imeBottom = 0;
    private View contentView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureEdgeToEdge();

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new SystemUIBridge(), "UlakSystemUI");
        }

        contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

                float density = getResources().getDisplayMetrics().density;
                if (density <= 0f) {
                    density = 1f;
                }

                safeTop = (int) Math.ceil(bars.top / density);
                safeRight = (int) Math.ceil(bars.right / density);
                safeBottom = (int) Math.ceil(bars.bottom / density);
                safeLeft = (int) Math.ceil(bars.left / density);
                imeBottom = (int) Math.ceil(Math.max(0, ime.bottom - bars.bottom) / density);

                pushInsetsToWebView();
                return windowInsets;
            });
            ViewCompat.requestApplyInsets(contentView);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (contentView != null) {
            ViewCompat.requestApplyInsets(contentView);
        }
    }

    @SuppressWarnings("deprecation")
    private void configureEdgeToEdge() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
            window.setStatusBarContrastEnforced(false);
        }

        WindowManager.LayoutParams lp = window.getAttributes();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        window.setAttributes(lp);

        applySystemBarIcons(false);
    }

    private void applySystemBarIcons(boolean lightBackground) {
        Window window = getWindow();
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(lightBackground);
            controller.setAppearanceLightNavigationBars(lightBackground);
        }
    }

    private void pushInsetsToWebView() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
            return;
        }
        final int t = safeTop;
        final int r = safeRight;
        final int b = safeBottom;
        final int l = safeLeft;
        final int ime = imeBottom;
        final String js =
            "window.__ulakApplyInsets&&window.__ulakApplyInsets("
                + t + "," + r + "," + b + "," + l + "," + ime + ");";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    private final class SystemUIBridge {
        @JavascriptInterface
        public String getInsets() {
            return safeTop + "," + safeRight + "," + safeBottom + "," + safeLeft + "," + imeBottom;
        }

        @JavascriptInterface
        public void setLightBars(boolean isLight) {
            runOnUiThread(() -> applySystemBarIcons(isLight));
        }
    }
}
