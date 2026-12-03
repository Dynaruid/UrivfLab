// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.view.View
import android.webkit.WebView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import org.json.JSONObject

@InvokeArg
class WatchSafeAreaArgs {
    lateinit var view: String
    lateinit var subscription: String
    lateinit var onChange: Channel
}

@InvokeArg
class UnwatchSafeAreaArgs {
    lateinit var view: String
    lateinit var subscription: String
}

internal class SafeAreaObserver(private val activity: Activity) {
    private data class InsetsSnapshot(val safeArea: Insets, val keyboardTop: Int?)
    private data class Subscription(val id: String, val channel: Channel, var last: InsetsSnapshot? = null)

    private val subscriptions = mutableMapOf<String, Subscription>()
    private var content: View? = null
    private var webView: WebView? = null
    private val webViewLocation = IntArray(2)
    private val layoutListener = View.OnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
        ViewCompat.getRootWindowInsets(view)?.let { insets -> publishInsets(insets, view) }
    }

    fun attach(webView: WebView) {
        // Listen on the host content so the WebView retains its own IME inset handling.
        val host = webView.parent as View
        this.webView?.removeOnLayoutChangeListener(layoutListener)
        if (content !== host) content?.let { ViewCompat.setOnApplyWindowInsetsListener(it, null) }
        this.webView = webView
        content = host
        webView.addOnLayoutChangeListener(layoutListener)
        ViewCompat.setOnApplyWindowInsetsListener(host) { view, insets ->
            val current = ViewCompat.getRootWindowInsets(view) ?: insets
            publishInsets(current, webView)
            ViewCompat.onApplyWindowInsets(view, insets)
        }
    }

    fun watch(invoke: Invoke) {
        val args = invoke.parseArgs(WatchSafeAreaArgs::class.java)
        activity.runOnUiThread {
            val host = content
            val view = webView
            if (host == null || view == null) {
                invoke.reject("WebView is not ready")
                return@runOnUiThread
            }
            val subscription = Subscription(args.subscription, args.onChange)
            subscriptions[args.view] = subscription
            ViewCompat.getRootWindowInsets(host)?.let { publishInsets(it, view) }
            ViewCompat.requestApplyInsets(host)
            invoke.resolve()
        }
    }

    fun unwatch(invoke: Invoke) {
        val args = invoke.parseArgs(UnwatchSafeAreaArgs::class.java)
        activity.runOnUiThread {
            if (subscriptions[args.view]?.id == args.subscription) subscriptions.remove(args.view)
            invoke.resolve()
        }
    }

    fun close() {
        subscriptions.clear()
        content?.let { ViewCompat.setOnApplyWindowInsetsListener(it, null) }
        content = null
        webView?.removeOnLayoutChangeListener(layoutListener)
        webView = null
    }

    private fun publishInsets(insets: WindowInsetsCompat, view: View) {
        if (subscriptions.isEmpty()) return
        val safeArea = insets.getInsetsIgnoringVisibility(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val keyboardTop = if (keyboard > 0) {
            view.getLocationInWindow(webViewLocation)
            (activity.window.decorView.height - keyboard - webViewLocation[1]).coerceAtLeast(0)
        } else null
        val snapshot = InsetsSnapshot(safeArea, keyboardTop)
        for (subscription in subscriptions.values) {
            if (snapshot == subscription.last) continue
            subscription.last = snapshot
            subscription.channel.send(JSObject().apply {
                put("top", safeArea.top)
                put("right", safeArea.right)
                put("bottom", safeArea.bottom)
                put("left", safeArea.left)
                put("keyboardTop", keyboardTop ?: JSONObject.NULL)
            })
        }
    }
}
