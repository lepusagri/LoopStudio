// Body of the Android MainActivity (without its package line, which the build inserts).
// Used by scripts/build-android-preview.ps1 and .github/workflows/android.yml.
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  // Band session: Android 17 requires the "Nearby devices" permission for connections into the
  // local network (apps targeting SDK 37). The interface checks and requests it through this.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(LocalNetwork(), "LoopStudioAndroid")
  }

  inner class LocalNetwork {
    @JavascriptInterface
    fun hasLocalNetwork(): Boolean =
      Build.VERSION.SDK_INT < 37 ||
        checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    @JavascriptInterface
    fun requestLocalNetwork() {
      if (!hasLocalNetwork()) runOnUiThread { requestPermissions(arrayOf(LOCAL_NETWORK), 4780) }
    }
  }

  companion object {
    const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
  }
}
