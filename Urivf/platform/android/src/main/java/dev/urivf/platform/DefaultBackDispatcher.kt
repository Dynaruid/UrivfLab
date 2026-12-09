// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.os.Build
import android.view.MotionEvent
import android.view.Window
import android.webkit.WebView
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.view.WindowCallbackWrapper
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import org.json.JSONArray

@InvokeArg
class AndroidBackArgs {
    lateinit var subscription: String
    var onEvent: Channel? = null
}

internal class DefaultBackDispatcher(
    private val activity: Activity,
    private val hasSelectionMenu: () -> Boolean,
    private val dismissSelectionMenu: () -> Unit,
) {
    private var dispatchingBack = false
    private var webView: WebView? = null
    private var subscription: String? = null
    private var events: Channel? = null
    private var gesture = false
    private var selectionAtEdge = false
    private var selectionGesture = false
    private var inputObserver: EdgeInputObserver? = null

    private inner class EdgeInputObserver(callback: Window.Callback) : WindowCallbackWrapper(callback) {
        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    val decor = activity.window.decorView
                    val edges = ViewCompat.getRootWindowInsets(decor)
                        ?.getInsets(WindowInsetsCompat.Type.systemGestures())
                    // A DOWN outside the floating menu can dismiss it before Android
                    // recognizes Back. Keep its claim for this edge touch sequence.
                    selectionAtEdge = predictive.isEnabled && hasSelectionMenu() && edges != null &&
                        (event.x < edges.left || event.x >= decor.width - edges.right)
                }
                MotionEvent.ACTION_UP -> selectionAtEdge = false
            }
            return super.dispatchTouchEvent(event)
        }
    }

    private val predictive = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            selectionGesture = selectionAtEdge || hasSelectionMenu()
            selectionAtEdge = false
            gesture = !selectionGesture && sendMotion("start", backEvent)
        }

        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (gesture) sendMotion("progress", backEvent)
        }

        override fun handleOnBackCancelled() = cancelGesture()

        override fun handleOnBackPressed() {
            if (selectionGesture || hasSelectionMenu()) {
                cancelGesture()
                dismissSelectionMenu()
                return
            }
            selectionAtEdge = false
            val phase = if (gesture) "commit" else "button"
            gesture = false
            events?.send(JSObject().apply {
                put("phase", phase)
                put("canGoBack", webView?.canGoBack() == true)
            })
        }
    }

    fun attach(view: WebView) {
        webView = view
        if (Build.VERSION.SDK_INT >= 34) {
            val host = activity as AppCompatActivity
            predictive.remove()
            host.onBackPressedDispatcher.addCallback(host, predictive)
            if (inputObserver == null) {
                inputObserver = EdgeInputObserver(host.window.callback).also {
                    host.window.callback = it
                }
            }
        }
    }

    private fun sendMotion(phase: String, event: BackEventCompat): Boolean {
        val channel = events ?: return false
        if (event.swipeEdge != BackEventCompat.EDGE_LEFT && event.swipeEdge != BackEventCompat.EDGE_RIGHT)
            return false
        val view = webView ?: return false
        val location = IntArray(2)
        view.getLocationOnScreen(location)
        val scale = view.resources.displayMetrics.density
        channel.send(JSObject().apply {
            put("phase", phase)
            put("progress", event.progress.coerceIn(0f, 1f).toDouble())
            put("swipeEdge", event.swipeEdge)
            put("touchOffset", JSONArray().apply {
                put(((event.touchX - location[0]) / scale).toDouble())
                put(((event.touchY - location[1]) / scale).toDouble())
            })
        })
        return true
    }

    fun cancelGesture() {
        if (gesture) events?.send(JSObject().apply { put("phase", "cancel") })
        gesture = false
        selectionGesture = false
        selectionAtEdge = false
    }

    fun setHandler(invoke: Invoke) {
        val args = invoke.parseArgs(AndroidBackArgs::class.java)
        activity.runOnUiThread {
            val supported = Build.VERSION.SDK_INT >= 34 && webView != null
            if (supported && (args.onEvent != null || subscription == args.subscription)) {
                cancelGesture()
                events = args.onEvent
                subscription = args.subscription.takeIf { events != null }
                predictive.isEnabled = events != null
            }
            invoke.resolve(JSObject().apply { put("predictive", supported) })
        }
    }

    fun close() {
        cancelGesture()
        predictive.remove()
        inputObserver?.let { if (activity.window.callback === it) activity.window.callback = it.wrapped }
        inputObserver = null
        events = null
        subscription = null
        webView = null
    }

    fun dispatch(invoke: Invoke) {
        activity.runOnUiThread {
            val host = activity as AppCompatActivity
            if (dispatchingBack || host.isFinishing || host.isDestroyed) {
                invoke.resolve()
                return@runOnUiThread
            }
            dispatchingBack = true
            val wasEnabled = predictive.isEnabled
            predictive.isEnabled = false
            try {
                // The frontend has already unregistered its Tauri core listener.
                host.onBackPressedDispatcher.onBackPressed()
                invoke.resolve()
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android back dispatch failed")
            } finally {
                predictive.isEnabled = wasEnabled && events != null
                dispatchingBack = false
            }
        }
    }
}
