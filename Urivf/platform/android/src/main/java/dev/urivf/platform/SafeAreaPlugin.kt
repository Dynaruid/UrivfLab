// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.fasterxml.jackson.databind.JsonNode
import org.json.JSONArray

@TauriPlugin
class SafeAreaPlugin(activity: Activity) : Plugin(activity) {
    /**
     * The controllers of one activity. Android replaces the activity and its WebView when, for
     * example, the font size or the navigation mode changes, but Tauri creates the plugin once.
     */
    private inner class Host(val activity: Activity) {
        val safeArea = SafeAreaObserver(activity)
        val processors = ProcessTextController(activity)
        val selection = TextSelectionController(activity, processors) { invoke, intent ->
            startActivityForResult(invoke, intent, "processedText")
        }
        val backDispatcher = DefaultBackDispatcher(activity, selection::hasMenu, selection::dismiss)
        val chrome = SystemChromeController(activity)
        val fileNames = DeviceFileNameResolver(activity)
        val ended get() = activity.isFinishing || activity.isDestroyed
        private var attachedView: WebView? = null

        fun attach(webView: WebView) {
            if (attachedView === webView) return
            attachedView = webView
            configureWebView(webView, getConfig(JsonNode::class.java))
            selection.attach(webView)
            backDispatcher.attach(webView)
            safeArea.attach(webView)
        }

        fun attachHostView() {
            if (attachedView == null) attachedHostWebView(activity)?.let(::attach)
        }

        fun close() {
            attachedView = null
            backDispatcher.close()
            selection.close()
            fileNames.close()
            safeArea.close()
        }
    }

    private var host = Host(activity)

    override fun load(webView: WebView) = host.attach(webView)

    @Command
    fun textSelection(invoke: Invoke) = withHost(invoke) { selection.apply(invoke) }

    @ActivityCallback
    fun processedText(invoke: Invoke, result: ActivityResult) = host.processors.result(invoke, result)

    @Command
    fun watchSafeArea(invoke: Invoke) = withHost(invoke) { safeArea.watch(invoke) }

    @Command
    fun unwatchSafeArea(invoke: Invoke) = withHost(invoke) { safeArea.unwatch(invoke) }

    @Command
    fun dispatchDefaultBack(invoke: Invoke) = withHost(invoke) { backDispatcher.dispatch(invoke) }

    @Command
    fun setBackHandler(invoke: Invoke) = withHost(invoke) { backDispatcher.setHandler(invoke) }

    @Command
    fun systemChrome(invoke: Invoke) = withHost(invoke) { chrome.apply(invoke) }

    @Command
    fun preferredLocales(invoke: Invoke) = withHost(invoke) {
        val locales = activity.resources.configuration.locales
        val tags = (0 until locales.size()).mapNotNull { locales[it]?.toLanguageTag() }
        invoke.resolve(JSObject().apply { put("locales", JSONArray(tags)) })
    }

    @Command
    fun deviceFileName(invoke: Invoke) = withHost(invoke) { fileNames.resolve(invoke) }

    /** Runs a command in the activity that sent it, which takes over when the current one has ended. */
    private fun withHost(invoke: Invoke, run: Host.() -> Unit) {
        val origin = if (invoke.isContextual) invoke.activity else host.activity
        (origin ?: host.activity).runOnUiThread {
            if (origin != null && origin !== host.activity && host.ended && !origin.isDestroyed) {
                host.close()
                host = Host(origin)
            }
            if (origin !== host.activity) {
                invoke.reject("Android host Activity is unavailable")
                return@runOnUiThread
            }
            host.attachHostView()
            host.run()
        }
    }

    override fun onPause(activity: AppCompatActivity) {
        if (activity !== host.activity) return
        host.backDispatcher.cancelGesture()
        host.selection.dismiss()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        if (activity === host.activity) host.close()
    }
}
