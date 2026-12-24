#!/usr/bin/env node
/**
 * Patches the Tauri-generated Android project (`src-tauri/gen/android`) after `tauri android init`:
 * 1. Configures compileSdk / targetSdk = 36 and cleartext LAN support.
 * 2. Enforces `Theme.Material3.Dark.NoActionBar` with `#061718` window background and transparent dark
 *    system bars so cold-start never flashes white and system UI stays dark regardless of OS theme.
 * 3. Injects real `WindowInsetsCompat` (status bar, display cutout, nav bar, and IME) into WebView
 *    CSS custom properties (`--android-safe-top`, `--android-safe-bottom`, `--android-ime-bottom`)
 *    because Android WebView frequently reports `0px` for `env(safe-area-inset-*)` under API 35/36 edge-to-edge.
 */
import fs from "node:fs";
import path from "node:path";

const androidDir = path.resolve(process.cwd(), "src-tauri/gen/android");
if (!fs.existsSync(androidDir)) {
  console.error(`Android project not found at ${androidDir}. Run "npx tauri android init" first.`);
  process.exit(1);
}

// 1. Patch app/build.gradle.kts
const gradlePath = path.join(androidDir, "app/build.gradle.kts");
if (fs.existsSync(gradlePath)) {
  let gradle = fs.readFileSync(gradlePath, "utf8");
  gradle = gradle
    .replace(/compileSdk\s*=\s*\d+/g, "compileSdk = 36")
    .replace(/targetSdk\s*=\s*\d+/g, "targetSdk = 36")
    .replace(
      /manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"false"/g,
      'manifestPlaceholders["usesCleartextTraffic"] = "true"',
    );
  fs.writeFileSync(gradlePath, gradle, "utf8");
  console.log(`Patched ${path.relative(process.cwd(), gradlePath)}`);
}

// 2. Patch res/values/themes.xml and res/values-night/themes.xml
const resDir = path.join(androidDir, "app/src/main/res");
const dayThemesPath = path.join(resDir, "values/themes.xml");
let styleName = "Theme.inpace";
if (fs.existsSync(dayThemesPath)) {
  const existingThemes = fs.readFileSync(dayThemesPath, "utf8");
  const match = existingThemes.match(/<style\s+name="([^"]+)"/);
  if (match?.[1]) {
    styleName = match[1];
  }
}

const darkThemeXml = `<resources xmlns:tools="http://schemas.android.com/tools">
    <!-- Always-dark Forest-Emerald theme so Android system bars and cold start match the app -->
    <style name="${styleName}" parent="Theme.Material3.Dark.NoActionBar">
        <item name="android:windowBackground">#061718</item>
        <item name="android:colorBackground">#061718</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">false</item>
        <item name="android:windowLightNavigationBar" tools:targetApi="27">false</item>
        <item name="android:enforceStatusBarContrast" tools:targetApi="29">false</item>
        <item name="android:enforceNavigationBarContrast" tools:targetApi="29">false</item>
    </style>
</resources>
`;

for (const rel of ["values/themes.xml", "values-night/themes.xml"]) {
  const target = path.join(resDir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, darkThemeXml, "utf8");
  console.log(`Patched ${path.relative(process.cwd(), target)} (${styleName})`);
}

// 3. Patch MainActivity.kt to enforce dark edge-to-edge system bars and inject WindowInsets into WebView
function findFileRecursive(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, filename);
      if (found) return found;
    } else if (entry.name === filename) {
      return full;
    }
  }
  return null;
}

const javaDir = path.join(androidDir, "app/src/main/java");
const mainActivityPath = findFileRecursive(javaDir, "MainActivity.kt");
if (!mainActivityPath) {
  console.error(`Could not locate MainActivity.kt under ${javaDir}`);
  process.exit(1);
}

const origMainActivity = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = origMainActivity.match(/^\s*package\s+([^\s]+)/m);
const pkgName = pkgMatch?.[1] ?? "top.inpace.app";

const mainActivityKt = `package ${pkgName}

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var safeTopDp = 0
  private var safeBottomDp = 0
  private var imeBottomDp = 0
  private var webViewStyled = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

    val bgColor = Color.parseColor("#061718")
    window.decorView.setBackgroundColor(bgColor)
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }

    ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val density = resources.displayMetrics.density.coerceAtLeast(1f)
      safeTopDp = (bars.top / density + 0.5f).toInt()
      safeBottomDp = (bars.bottom / density + 0.5f).toInt()
      imeBottomDp = (ime.bottom / density + 0.5f).toInt()
      injectSafeAreaVars(view)
      insets
    }
    ViewCompat.requestApplyInsets(window.decorView)

    // Re-apply after initial WebView document load on cold start.
    window.decorView.postDelayed({ injectSafeAreaVars(window.decorView) }, 400L)
    window.decorView.postDelayed({ injectSafeAreaVars(window.decorView) }, 1200L)
  }

  override fun onResume() {
    super.onResume()
    window.decorView.post { injectSafeAreaVars(window.decorView) }
  }

  private fun findWebView(root: View): WebView? {
    if (root is WebView) return root
    if (root is ViewGroup) {
      for (i in 0 until root.childCount) {
        val found = findWebView(root.getChildAt(i))
        if (found != null) return found
      }
    }
    return null
  }

  private fun injectSafeAreaVars(root: View) {
    val webView = findWebView(root) ?: return
    if (!webViewStyled) {
      webViewStyled = true
      webView.setBackgroundColor(Color.parseColor("#061718"))
    }
    val js = """
      (function() {
        var r = document.documentElement && document.documentElement.style;
        if (r) {
          r.setProperty('--android-safe-top', '\${safeTopDp}px');
          r.setProperty('--android-safe-bottom', '\${safeBottomDp}px');
          r.setProperty('--android-ime-bottom', '\${imeBottomDp}px');
        }
        if (document.body) {
          document.body.classList.toggle('is-ime-open', \${imeBottomDp} > 80);
        }
      })();
    """.trimIndent()
    webView.post { webView.evaluateJavascript(js, null) }
  }
}
`;

fs.writeFileSync(mainActivityPath, mainActivityKt, "utf8");
console.log(`Patched ${path.relative(process.cwd(), mainActivityPath)} (package ${pkgName})`);
