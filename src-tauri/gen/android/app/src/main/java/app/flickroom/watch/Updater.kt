package app.flickroom.watch

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.WebView
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

// Finds newer releases on GitHub and hands the APK to Android's own installer. Android asks the
// viewer to confirm and only accepts an APK signed with the same key as the installed app.
class Updater(private val activity: Activity, app: WebView) {
    private val releases = "https://github.com/rexlNico/flickroom/releases/"
    private val worker = Executors.newSingleThreadExecutor()
    private var offer: JSONObject? = null
    private var waitingForPermission: File? = null

    init {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            WebViewCompat.addWebMessageListener(app, "FlickUpdate",
                setOf("http://tauri.localhost", "https://tauri.localhost")
            ) { _, message, _, main, reply ->
                if (main) when (message.data) {
                    "check" -> run(reply, "check") { check(reply) }
                    "install" -> run(reply, "install") { download(reply) }
                }
            }
    }

    private fun run(reply: JavaScriptReplyProxy, step: String, work: () -> Unit) = worker.execute {
        runCatching(work).onFailure {
            android.util.Log.w("Flickroom", "Update $step failed", it)
            tell(reply, JSONObject().put("state", "failed").put("step", step))
        }
    }
    private fun tell(reply: JavaScriptReplyProxy, data: JSONObject) =
        activity.runOnUiThread { runCatching { reply.postMessage(data.toString()) } }

    private fun open(url: String): HttpURLConnection {
        val link = URL(url)
        require(link.protocol == "https")
        return (link.openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            // GitHub redirects downloads to its file server. HTTPS never redirects to HTTP here.
            require(responseCode == 200) { "HTTP $responseCode" }
        }
    }
    private fun numbers(version: String) = version.split(".").map { it.toInt() }.also { require(it.size == 3) }
    private fun newer(version: String): Boolean {
        val (a, b) = numbers(version) to numbers(BuildConfig.VERSION_NAME)
        return a.zip(b).firstOrNull { it.first != it.second }?.let { it.first > it.second } ?: false
    }

    private fun check(reply: JavaScriptReplyProxy) {
        val connection = open(releases + "latest/download/android.json")
        val data = connection.inputStream.use { JSONObject(it.readBytes().decodeToString()) }
        connection.disconnect()
        val version = data.getString("version")
        offer = data.takeIf { newer(version) }
        tell(reply, JSONObject().put("state", if (offer != null) "available" else "current").put("version", version))
    }

    private fun download(reply: JavaScriptReplyProxy) {
        val data = requireNotNull(offer)
        val version = data.getString("version").also(::numbers)
        val wanted = data.getString("sha256").lowercase()
        val folder = File(activity.cacheDir, "updates").apply { mkdirs() }
        val apk = File(folder, "Flickroom-$version.apk")
        folder.listFiles()?.filter { it != apk }?.forEach { it.delete() }
        if (!apk.exists() || hash(apk) != wanted) {
            val connection = open(releases + "download/v$version/Flickroom-android.apk")
            val total = connection.contentLengthLong
            var done = 0L
            var shown = -1
            connection.inputStream.use { input ->
                apk.outputStream().use { output ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        output.write(buffer, 0, n)
                        done += n
                        require(done < 300_000_000)
                        val percent = if (total > 0) (done * 100 / total).toInt() else 0
                        if (percent != shown) {
                            shown = percent
                            tell(reply, JSONObject().put("state", "downloading").put("percent", percent))
                        }
                    }
                }
            }
            connection.disconnect()
            if (hash(apk) != wanted) {
                apk.delete()
                error("The download is damaged")
            }
        }
        activity.runOnUiThread { install(apk) }
        tell(reply, JSONObject().put("state", "installing"))
    }

    private fun hash(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun allowed() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    private fun install(apk: File) {
        if (!allowed()) {
            // Android wants this switched on once per app. The installer opens after returning.
            waitingForPermission = apk
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName)))
            return
        }
        val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", apk)
        activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }

    fun resume() {
        val apk = waitingForPermission ?: return
        waitingForPermission = null
        if (allowed()) install(apk)
    }
    fun destroy() = worker.shutdownNow()
}
