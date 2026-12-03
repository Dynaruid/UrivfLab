// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import androidx.appcompat.app.AppCompatActivity
import app.tauri.plugin.Invoke

internal class DefaultBackDispatcher(private val activity: Activity) {
    private var dispatchingBack = false

    fun dispatch(invoke: Invoke) {
        activity.runOnUiThread {
            val host = activity as AppCompatActivity
            if (dispatchingBack || host.isFinishing || host.isDestroyed) {
                invoke.resolve()
                return@runOnUiThread
            }
            dispatchingBack = true
            try {
                // The frontend has already unregistered its Tauri core listener.
                host.onBackPressedDispatcher.onBackPressed()
                invoke.resolve()
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android back dispatch failed")
            } finally {
                dispatchingBack = false
            }
        }
    }
}
