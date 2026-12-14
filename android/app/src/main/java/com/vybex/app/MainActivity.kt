package com.vybex.app

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ImageView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private var pendingRequest: PermissionRequest? = null
    private var pendingInstallFile: File? = null
    private var activeDownloadId = -1L

    private val appUrl = "https://approved-elevation-arena-functional.trycloudflare.com"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val splash = ImageView(this)
        splash.scaleType = ImageView.ScaleType.CENTER_CROP
        splash.setBackgroundColor(android.graphics.Color.BLACK)
        splash.setImageDrawable(Drawable.createFromStream(assets.open("vybex-anime.png"), null))
        setContentView(splash)
        Handler(Looper.getMainLooper()).postDelayed({ openApp() }, 2000)
    }

    private fun openApp() {
        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
        webView.clearCache(true)
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.addJavascriptInterface(UpdateBridge(), "VybexAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?) = false
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val permissions = arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
                val missing = permissions.filter {
                    checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
                }
                if (missing.isEmpty()) request.grant(request.resources)
                else {
                    pendingRequest = request
                    requestPermissions(missing.toTypedArray(), 100)
                }
            }
        }

        setContentView(webView)
        webView.loadUrl(appUrl)
    }

    inner class UpdateBridge {
        @JavascriptInterface
        fun getVersionCode(): Int {
            @Suppress("DEPRECATION")
            val info = packageManager.getPackageInfo(packageName, 0)
            return if (Build.VERSION.SDK_INT >= 28) {
                info.longVersionCode.toInt()
            } else {
                @Suppress("DEPRECATION")
                info.versionCode
            }
        }

        @JavascriptInterface
        fun downloadAndInstall(url: String): Boolean {
            val prefix = "https://github.com/Sefineiger2013/Vybex/releases/download/"
            if (!url.startsWith(prefix) || !url.endsWith("/app-release.apk")) return false
            runOnUiThread {
                try {
                    startApkDownload(url)
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, "הורדת העדכון נכשלה", Toast.LENGTH_LONG).show()
                }
            }
            return true
        }
    }

    private fun startApkDownload(url: String) {
        val file = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "vybex-update.apk")
        if (file.exists()) file.delete()

        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle("עדכון VYBEX")
            .setDescription("מוריד את הגרסה החדשה")
            .setMimeType("application/vnd.android.package-archive")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "vybex-update.apk")

        val manager = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
        activeDownloadId = manager.enqueue(request)

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) != activeDownloadId) return
                try {
                    unregisterReceiver(this)
                } catch (_: Exception) {
                }

                val query = DownloadManager.Query().setFilterById(activeDownloadId)
                manager.query(query).use { cursor ->
                    val successful = cursor != null && cursor.moveToFirst() &&
                        cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) ==
                        DownloadManager.STATUS_SUCCESSFUL

                    if (successful && file.exists()) {
                        pendingInstallFile = file
                        continueInstallIfAllowed()
                    } else {
                        Toast.makeText(this@MainActivity, "הורדת העדכון נכשלה", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }

        ContextCompat.registerReceiver(
            this, receiver,
            IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        Toast.makeText(this, "הורדת העדכון התחילה", Toast.LENGTH_LONG).show()
    }

    private fun continueInstallIfAllowed() {
        val file = pendingInstallFile ?: return
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
            Toast.makeText(this, "אשר התקנת אפליקציות ממקור זה ואז חזור ל־VYBEX", Toast.LENGTH_LONG).show()
            startActivity(
                Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:$packageName")
                )
            )
            return
        }
        installApk(file)
    }

    private fun installApk(file: File) {
        pendingInstallFile = null
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
    }

    override fun onResume() {
        super.onResume()
        if (pendingInstallFile != null &&
            (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls())
        ) {
            installApk(pendingInstallFile!!)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 100) {
            val request = pendingRequest
            pendingRequest = null
            if (grantResults.isNotEmpty() &&
                grantResults.all { it == PackageManager.PERMISSION_GRANTED }
            ) request?.grant(request.resources) else request?.deny()
        }
    }

    @Deprecated("Deprecated in Android")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }
}
