// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.view.ViewGroup
import android.webkit.WebView
import androidx.core.view.descendants

/** Tauri can register a mobile plugin after its Activity has attached the WebView. */
internal fun attachedHostWebView(activity: Activity): WebView? {
    val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return null
    return content.descendants.filterIsInstance<WebView>().singleOrNull()
}
