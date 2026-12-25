package app.flickroom.watch

import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var instagram: InstagramPanel? = null
  private var updater: Updater? = null
  private var app: WebView? = null
  private val network = object : ConnectivityManager.NetworkCallback() {
    // Android tells apps about Wi-Fi and mobile data changes only through this callback.
    override fun onAvailable(network: Network) {
      runOnUiThread { app?.evaluateJavascript("dispatchEvent(new Event('flick-network'))", null) }
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    app = webView
    webView.setBackgroundColor(Color.BLACK)
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    updater = Updater(this, webView)
    instagram = InstagramPanel(webView, findViewById<FrameLayout>(android.R.id.content))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // A locked screen suspends the app, which used to drop the room.
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    val root = findViewById<View>(android.R.id.content)
    root.setBackgroundColor(Color.BLACK)
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
        WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    // White icons on black, like Instagram's Reels.
    WindowCompat.getInsetsController(window, root).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = app ?: return finish()
        view.evaluateJavascript("window.flickBack ? window.flickBack() : false") {
          if (it != "true") moveTaskToBack(true)
        }
      }
    })
    // Recents starts the app with its old link again, for example after a restart of the phone.
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) invited(intent)
    getSystemService(ConnectivityManager::class.java).let {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) it.registerDefaultNetworkCallback(network)
    }
  }

  // The page asks before joining, because any website could open such a link.
  private fun invited(intent: Intent?, tries: Int = 40) {
    val code = intent?.data?.takeIf { it.scheme == "flickroom" && it.host == "join" }?.pathSegments?.singleOrNull() ?: return
    // Room codes never contain 0, 1, I or O.
    if (!code.matches(Regex("[2-9A-HJ-NP-Za-hj-np-z]{6}")) || tries == 0) return
    app?.evaluateJavascript("window.flickInvite ? window.flickInvite('$code') : false") {
      if (it != "true") window.decorView.postDelayed({ invited(intent, tries - 1) }, 400)
    } ?: window.decorView.postDelayed({ invited(intent, tries - 1) }, 400)
  }
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    invited(intent)
  }
  override fun onPause() { instagram?.pause(); super.onPause() }
  override fun onResume() { super.onResume(); instagram?.resume(); updater?.resume() }
  override fun onDestroy() {
    runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network) }
    instagram?.destroy()
    updater?.destroy()
    super.onDestroy()
  }
}
