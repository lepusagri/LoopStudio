// Body of the Android MainActivity (without its package line, which the build inserts).
// Used by scripts/build-android-preview.ps1 and .github/workflows/android.yml.
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  /** Lets the app receive multicast (mDNS) while it looks for or announces a band master. */
  private var multicast: WifiManager.MulticastLock? = null

  override fun onDestroy() {
    multicast?.let { if (it.isHeld) it.release() }
    multicast = null
    super.onDestroy()
  }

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

    /** Recording and monitoring: the native engine opens the input only with this permission. */
    @JavascriptInterface
    fun hasMicrophone(): Boolean = checkSelfPermission(MICROPHONE) == PackageManager.PERMISSION_GRANTED

    @JavascriptInterface
    fun requestMicrophone() {
      if (!hasMicrophone()) runOnUiThread { requestPermissions(arrayOf(MICROPHONE), 4781) }
    }

    /** Android drops multicast packets unless an app holds a multicast lock. */
    @JavascriptInterface
    fun setMulticast(on: Boolean) {
      runOnUiThread {
        val lock = multicast ?: (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
          .createMulticastLock("loopstudio-band")
          .apply { setReferenceCounted(false) }
          .also { multicast = it }
        if (on && !lock.isHeld) lock.acquire()
        if (!on && lock.isHeld) lock.release()
      }
    }
  }

  companion object {
    const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
    const val MICROPHONE = "android.permission.RECORD_AUDIO"
  }
}
