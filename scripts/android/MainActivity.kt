// Body of the Android MainActivity (without its package line, which the build inserts).
// Used by scripts/build-android-preview.ps1 and .github/workflows/android.yml.
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  /** Lets the app receive multicast (mDNS) while it looks for or announces a band master. */
  private var multicast: WifiManager.MulticastLock? = null

  /** USB audio driver (prototype): the open USB interface, held while the driver streams. */
  private var usbConnection: UsbDeviceConnection? = null

  override fun onDestroy() {
    multicast?.let { if (it.isHeld) it.release() }
    multicast = null
    usbConnection?.close()
    usbConnection = null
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

    /** USB audio driver: the attached audio devices, as JSON (name, vendor, product). */
    @JavascriptInterface
    fun usbAudioDevices(): String =
      usbManager().deviceList.values.filter { isAudio(it) }.joinToString(",", "[", "]") {
        val name = (it.productName ?: it.deviceName).replace("\\", "").replace("\"", "")
        "{\"name\":\"$name\",\"vendor\":${it.vendorId},\"product\":${it.productId}}"
      }

    /** Asks for access to the USB audio device (Android shows its own dialog). */
    @JavascriptInterface
    fun requestUsbAudio() {
      val device = usbAudioDevice() ?: return
      val manager = usbManager()
      if (manager.hasPermission(device)) return
      val intent = Intent(USB_PERMISSION).setPackage(packageName)
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      runOnUiThread { manager.requestPermission(device, PendingIntent.getBroadcast(this@MainActivity, 0, intent, flags)) }
    }

    /**
     * Opens the USB audio device and takes its audio interfaces from the kernel driver (Android
     * then no longer plays through it). Returns the file descriptor for the driver, or -1 while
     * there is no device or no permission yet.
     */
    @JavascriptInterface
    fun openUsbAudio(): Int {
      usbConnection?.let { return it.fileDescriptor }
      val device = usbAudioDevice() ?: return -1
      val manager = usbManager()
      if (!manager.hasPermission(device)) return -1
      val connection = manager.openDevice(device) ?: return -1
      val claimed = mutableSetOf<Int>()
      for (i in 0 until device.interfaceCount) {
        val intf = device.getInterface(i)
        if (intf.interfaceClass == UsbConstants.USB_CLASS_AUDIO && claimed.add(intf.id)) {
          connection.claimInterface(intf, true)
        }
      }
      usbConnection = connection
      return connection.fileDescriptor
    }

    /** Gives the USB audio device back to Android (after the driver stopped). */
    @JavascriptInterface
    fun closeUsbAudio() {
      usbConnection?.close()
      usbConnection = null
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

  private fun usbManager() = getSystemService(Context.USB_SERVICE) as UsbManager

  private fun isAudio(device: UsbDevice) =
    (0 until device.interfaceCount).any { device.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_AUDIO }

  /** The USB audio device to drive: a Focusrite interface first, else the first audio device. */
  private fun usbAudioDevice(): UsbDevice? {
    val devices = usbManager().deviceList.values.filter { isAudio(it) }
    return devices.firstOrNull { it.vendorId == FOCUSRITE } ?: devices.firstOrNull()
  }

  companion object {
    const val FOCUSRITE = 0x1235
    const val USB_PERMISSION = "local.loopstudio.USB_PERMISSION"
    const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
    const val MICROPHONE = "android.permission.RECORD_AUDIO"
  }
}
