package app.flickroom.watch

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.webkit.*
import android.widget.FrameLayout
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

// Instagram is never loaded into the privileged Tauri WebView. Its page sits behind the player
// and comes to the front only when the viewer opens it.
class InstagramPanel(private val app: WebView, private val root: FrameLayout) {
    private val home = "https://www.instagram.com/"
    private var page: WebView? = null
    private var shown = false
    private var awake = true
    private var foreground = true

    init {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addWebMessageListener(app, "InstagramPanel",
                setOf("http://tauri.localhost", "https://tauri.localhost", "http://localhost:5173")
            ) { _, message, _, main, reply ->
                if (!main) return@addWebMessageListener
                val data = runCatching { JSONObject(message.data ?: "") }.getOrNull()
                    ?: return@addWebMessageListener
                update(data) { result -> reply.postMessage(result) }
            }
        }
    }

    private fun allowed(uri: Uri): Boolean =
        uri.scheme == "https" && uri.host in setOf("www.instagram.com", "instagram.com", "m.instagram.com") &&
            uri.userInfo == null && uri.port in listOf(-1, 443)

    // A separate profile gets its own process, so Instagram's scripts cannot stall the player.
    private fun separate(view: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return
        val profile = ProfileStore.getInstance().getOrCreateProfile("instagram")
        WebViewCompat.setProfile(view, profile.name)
        val cookies = profile.cookieManager
        val old = CookieManager.getInstance()
        // Earlier versions signed in inside the shared profile. Keep that sign-in.
        if (cookies.getCookie(home)?.contains("ds_user_id=") != true)
            old.getCookie(home)?.takeIf { it.contains("ds_user_id=") }?.split("; ")?.forEach {
                cookies.setCookie(home, "$it; Domain=.instagram.com; Path=/; Secure; Max-Age=31536000")
            }
        cookies.flush()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun browser(): WebView = WebView(app.context).apply {
        separate(this)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.setSupportMultipleWindows(false)
        setBackgroundColor(Color.BLACK)
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.isForMainFrame && !allowed(request.url)
            // Without this a crashed Instagram page would take the whole app down.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                root.removeView(view)
                view.destroy()
                if (page === view) page = null
                return true
            }
        }
        val source = app.context.assets.open("instagram-source.js").bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(this, source, setOf("https://www.instagram.com",
            "https://instagram.com", "https://m.instagram.com"))
        root.addView(this, 0, FrameLayout.LayoutParams(-1, -1))
        loadUrl(home + "reels/")
    }

    private fun update(data: JSONObject, reply: (String) -> Unit) {
        val view = page ?: browser().also { page = it; shown = false; awake = true }
        val show = data.optBoolean("show")
        val scale = app.width.toDouble() / data.optInt("width", 1).coerceAtLeast(1)
        val top = if (show) (data.optInt("top") * scale).toInt().coerceIn(0, app.height / 2) else 0
        val bottom = if (show) (data.optInt("bottom") * scale).toInt().coerceIn(0, app.height / 3) else 0
        val params = view.layoutParams as FrameLayout.LayoutParams
        if (params.topMargin != top || params.bottomMargin != bottom) {
            params.topMargin = top
            params.bottomMargin = bottom
            view.layoutParams = params
        }
        val path = data.optString("open")
        // While enough Reels are waiting, the hidden page neither draws nor runs its media.
        val wake = show || data.optBoolean("busy") || path.isNotEmpty()
        if (wake != awake) {
            awake = wake
            view.visibility = if (wake) View.VISIBLE else View.INVISIBLE
            if (wake && foreground) view.onResume() else view.onPause()
        }
        if (show != shown) {
            shown = show
            if (show) { view.bringToFront(); view.requestFocus() }
            else { app.bringToFront(); app.requestFocus() }
        }
        if (path == "<") { if (view.canGoBack()) view.goBack() }
        else if (path.startsWith("/") && !path.startsWith("//")) view.loadUrl(home + path.drop(1))
        if (!allowed(Uri.parse(view.url ?: ""))) return
        view.evaluateJavascript("window.__flick ? window.__flick($data) : null") { result ->
            if (result != null && result.length < 400_000) reply(result)
        }
    }

    fun pause() { foreground = false; page?.onPause() }
    fun resume() { foreground = true; if (awake) page?.onResume() }
    fun destroy() {
        page?.let { root.removeView(it); it.destroy() }
        page = null
    }
}
