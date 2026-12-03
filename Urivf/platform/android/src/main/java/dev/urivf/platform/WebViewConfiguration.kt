// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.fasterxml.jackson.databind.JsonNode

internal fun configureWebView(webView: WebView, config: JsonNode) {
    config.get("androidWebViewHaptics")?.let { webView.isHapticFeedbackEnabled = it.asBoolean() }
    if (
        config.path("androidCrossOriginIsolated").asBoolean(false) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)
    ) {
        val profile = WebViewCompat.getProfile(webView)
        profile.setCrossOriginIsolatedAllowlist(
            profile.getCrossOriginIsolatedAllowlist() + "https://tauri.localhost"
        )
    }
}
