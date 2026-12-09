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
class SafeAreaPlugin(private val activity: Activity) : Plugin(activity) {
    private val safeArea = SafeAreaObserver(activity)
    private val processors = ProcessTextController(activity)
    private val selection = TextSelectionController(activity, processors) { invoke, intent ->
        startActivityForResult(invoke, intent, "processedText")
    }
    private val backDispatcher = DefaultBackDispatcher(activity, selection::hasMenu, selection::dismiss)
    private val chrome = SystemChromeController(activity)
    private val fileNames = DeviceFileNameResolver(activity)
    private var attachedView: WebView? = null

    override fun load(webView: WebView) {
        if (attachedView === webView) return
        attachedView = webView
        configureWebView(webView, getConfig(JsonNode::class.java))
        selection.attach(webView)
        backDispatcher.attach(webView)
        safeArea.attach(webView)
    }

    @Command
    fun textSelection(invoke: Invoke) = withHostView(invoke) { selection.apply(invoke) }

    @ActivityCallback
    fun processedText(invoke: Invoke, result: ActivityResult) = processors.result(invoke, result)

    @Command
    fun watchSafeArea(invoke: Invoke) = withHostView(invoke) { safeArea.watch(invoke) }

    @Command
    fun unwatchSafeArea(invoke: Invoke) = safeArea.unwatch(invoke)

    @Command
    fun dispatchDefaultBack(invoke: Invoke) = backDispatcher.dispatch(invoke)

    @Command
    fun setBackHandler(invoke: Invoke) = withHostView(invoke) { backDispatcher.setHandler(invoke) }

    private fun withHostView(invoke: Invoke, run: () -> Unit) {
        activity.runOnUiThread {
            if (invoke.isContextual && invoke.activity !== activity) {
                invoke.reject("Android host Activity is unavailable")
                return@runOnUiThread
            }
            if (attachedView == null && invoke.activity === activity)
                attachedHostWebView(activity)?.let(::load)
            run()
        }
    }

    @Command
    fun systemChrome(invoke: Invoke) = chrome.apply(invoke)

    @Command
    fun preferredLocales(invoke: Invoke) {
        activity.runOnUiThread {
            val locales = activity.resources.configuration.locales
            val tags = (0 until locales.size()).mapNotNull { locales[it]?.toLanguageTag() }
            invoke.resolve(JSObject().apply { put("locales", JSONArray(tags)) })
        }
    }

    @Command
    fun deviceFileName(invoke: Invoke) = fileNames.resolve(invoke)

    override fun onPause(activity: AppCompatActivity) {
        if (activity != this.activity) return
        backDispatcher.cancelGesture()
        selection.dismiss()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        if (activity != this.activity) return
        attachedView = null
        backDispatcher.close()
        selection.close()
        fileNames.close()
        safeArea.close()
    }
}
