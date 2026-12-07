// Reproducible native config for the RFE Android build (CNG; android/ is never hand-edited).
//  - RFE_DEBUG_KEYSTORE=<path>: sign debug/rehearsal builds with an existing keystore, so an
//    RN build can be installed over the Flutter debug build (same package + signature).
//  - RFE_RELEASE_KEYSTORE=<path> with RFE_RELEASE_STOREPASS_FILE=<path to a file holding the password> (and optionally
//    RFE_RELEASE_KEY_ALIAS, default "upload"): sign the release variant with the production key. The password is read
//    by Gradle at build time; it is never written into the generated project.
//  - RFE_TEST_BUILD=1: make the release variant debuggable for `adb run-as` verification.
//    Never set for real releases.
//  - allowBackup=false, as in the Flutter app: neither cloud backup nor adb backup may carry device keys or tokens.
//  - Network security config identical to the Flutter app's: cleartext is refused app-wide except
//    to 127.0.0.1, which the media loopback proxy needs (agent traffic stays pinned HTTPS).
//  - MainActivity relabels a text/plain share that carries a file, so the share library does not read it as typed text.
//  - The share library (in node_modules) is patched; see patchShareLibrary.js.
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withAppBuildGradle, withDangerousMod, withMainActivity } = require('expo/config-plugins');
const { applyShareLibraryPatch } = require('./patchShareLibrary');

const NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<!-- Cleartext only to loopback, for the media proxy (MediaProxy.kt). Every agent request stays on
     the TLS-pinned HTTPS path, which this config does not touch. -->
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
    <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`;

function withSigningAndDebuggable(config) {
  return withAppBuildGradle(config, (cfg) => {
    let g = cfg.modResults.contents;
    const ks = process.env.RFE_DEBUG_KEYSTORE;
    if (ks) {
      g = g.replace(/storeFile file\('debug\.keystore'\)/, `storeFile file(${JSON.stringify(ks)})`);
    }
    const relKs = process.env.RFE_RELEASE_KEYSTORE;
    const relPass = process.env.RFE_RELEASE_STOREPASS_FILE;
    // The key password defaults to the store password; CI keeps them as separate secrets.
    const relKeyPass = process.env.RFE_RELEASE_KEYPASS_FILE || relPass;
    if (relKs && relPass) {
      const alias = process.env.RFE_RELEASE_KEY_ALIAS || 'upload';
      const block = `        release {
            storeFile file(${JSON.stringify(relKs)})
            storePassword new File(${JSON.stringify(relPass)}).text.trim()
            keyAlias ${JSON.stringify(alias)}
            keyPassword new File(${JSON.stringify(relKeyPass)}).text.trim()
        }
`;
      if (!/signingConfigs \{/.test(g)) throw new Error('withRfeAndroid: no signingConfigs block to extend');
      g = g.replace(/(signingConfigs \{\n)/, `$1${block}`);
      // The release build type ships with the debug config in the Expo template; point it at the production key.
      g = g.replace(/(buildTypes \{[\s\S]*?release \{[\s\S]*?)signingConfig signingConfigs\.debug/, '$1signingConfig signingConfigs.release');
    } else if (relKs || relPass) {
      throw new Error('withRfeAndroid: set both RFE_RELEASE_KEYSTORE and RFE_RELEASE_STOREPASS_FILE');
    }
    // Release lint (lintVital) re-analyses every module for minutes and gates nothing the CI does not already check.
    if (!g.includes('checkReleaseBuilds')) {
      g = g.replace(/(\nandroid \{\n)/, '$1    lint {\n        checkReleaseBuilds false\n    }\n');
    }
    if (process.env.RFE_TEST_BUILD === '1' && !g.includes('debuggable true')) {
      // Anchored on buildTypes so the signing config's own `release {` is not the one that gets it (audit F-68).
      g = g.replace(/(buildTypes \{[\s\S]*?\n\s*release \{\n)/, '$1            debuggable true\n');
    }
    cfg.modResults.contents = g;
    return cfg;
  });
}

function withNetworkSecurityConfig(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'network_security_config.xml'), NETWORK_SECURITY_CONFIG);
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application[0];
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    // The config above is the single source of truth for cleartext.
    delete app.$['android:usesCleartextTraffic'];
    // The device key, tokens and pins live here; the Flutter app opted out of backup and so does this one.
    app.$['android:allowBackup'] = 'false';
    return cfg;
  });
}

// FileProvider for handing single files to other apps (open with / share). Only cache/share, cache/open, cache/updates
// and the app's own downloads folder (a download that could not be copied to the shared Downloads) are exposed.
const FILE_PATHS = `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="share" path="share/" />
    <cache-path name="open" path="open/" />
    <cache-path name="updates" path="updates/" />
    <files-path name="downloads" path="downloads/" />
</paths>
`;

function withFileProvider(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'rfe_file_paths.xml'), FILE_PATHS);
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application[0];
    // The in-app updater hands a downloaded APK to the system installer.
    const perms = cfg.modResults.manifest['uses-permission'] ?? (cfg.modResults.manifest['uses-permission'] = []);
    if (!perms.some((p) => p.$['android:name'] === 'android.permission.REQUEST_INSTALL_PACKAGES')) {
      perms.push({ $: { 'android:name': 'android.permission.REQUEST_INSTALL_PACKAGES' } });
    }
    app.provider = (app.provider ?? []).filter((p) => p.$['android:authorities'] !== '${applicationId}.rfe.fileprovider');
    app.provider.push({
      $: {
        'android:name': 'androidx.core.content.FileProvider',
        'android:authorities': '${applicationId}.rfe.fileprovider',
        'android:exported': 'false',
        'android:grantUriPermissions': 'true',
      },
      'meta-data': [{ $: { 'android:name': 'android.support.FILE_PROVIDER_PATHS', 'android:resource': '@xml/rfe_file_paths' } }],
    });
    return cfg;
  });
}

// expo-share-intent reads every text/plain share as typed text and ignores the attached file, so a shared .txt file
// would be dropped. A generic binary type sends it down the library's file path; only the intent's type changes.
const SHARED_TEXT_FILE_HELPER = `  private fun keepSharedTextFile(intent: Intent?) {
    if (intent == null) return
    try {
      if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
      if (intent.action == Intent.ACTION_SEND && !sharedStreamReadable(intent)) {
        // The share library throws on a shared file whose URI gives no row, in onCreate as in onNewIntent: drop that share.
        android.util.Log.w("RFE", "ignored an unreadable share")
        intent.removeExtra(Intent.EXTRA_STREAM)
        intent.action = Intent.ACTION_MAIN
        intent.type = null
        return
      }
      if (intent.type?.startsWith("text/plain") != true || !intent.hasExtra(Intent.EXTRA_STREAM)) return
      intent.setDataAndType(intent.data, "application/octet-stream")
    } catch (e: Exception) {
      android.util.Log.w("RFE", "could not inspect the incoming share", e)
    }
  }

  private fun sharedStreamReadable(intent: Intent): Boolean {
    @Suppress("DEPRECATION")
    val uri = intent.getParcelableExtra<android.net.Uri>(Intent.EXTRA_STREAM) ?: return true
    if (uri.scheme != "content") return true
    // Only a provider that answers with no row is the case the library crashes on; a refusal or a null answer is
    // left for the library to handle, so a readable share is never dropped here.
    return try {
      contentResolver.query(uri, null, null, null, null)?.use { it.moveToFirst() } ?: true
    } catch (e: Exception) {
      true
    }
  }
`;

/**
 * Returns the Kotlin source of MainActivity with the shared-text-file fix added: onCreate and onNewIntent relabel the
 * incoming intent before calling super, which is where the share library first reads it. Throws if an anchor is missing.
 */
function keepSharedTextFiles(source) {
  if (source.includes('private fun keepSharedTextFile(')) return source;
  const insert = (text, anchor, replacement) => {
    if (!anchor.test(text)) throw new Error(`withRfeAndroid: MainActivity has no match for ${anchor}`);
    return text.replace(anchor, replacement);
  };
  let out = insert(source, /^([ \t]*)super\.onCreate\(/m, '$1keepSharedTextFile(intent)\n$&');
  let added = SHARED_TEXT_FILE_HELPER;
  const ownOnNewIntent = /override fun onNewIntent\(\s*(\w+)\s*:[^)]*\)[^{]*\{\n/;
  if (ownOnNewIntent.test(out)) {
    out = out.replace(ownOnNewIntent, '$&    keepSharedTextFile($1)\n');
  } else {
    added = `  override fun onNewIntent(intent: Intent) {
    keepSharedTextFile(intent)
    // The share library throws on a shared file whose URI gives no row; drop that share instead of closing the app.
    try {
      super.onNewIntent(intent)
    } catch (e: RuntimeException) {
      android.util.Log.w("RFE", "ignored an unreadable share", e)
    }
  }

${added}`;
  }
  out = insert(out, /class MainActivity\b[^{]*\{\n/, `$&${added}\n`);
  if (!/^import android\.content\.Intent$/m.test(out)) {
    out = insert(out, /^package .+\n/m, '$&\nimport android.content.Intent');
  }
  return out;
}

function withSharedTextFiles(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') throw new Error('withRfeAndroid: expected a Kotlin MainActivity');
    cfg.modResults.contents = keepSharedTextFiles(cfg.modResults.contents);
    return cfg;
  });
}

function withPatchedShareLibrary(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      applyShareLibraryPatch(cfg.modRequest.projectRoot);
      return cfg;
    },
  ]);
}

module.exports = function withRfeAndroid(config) {
  return withPatchedShareLibrary(withSharedTextFiles(withFileProvider(withNetworkSecurityConfig(withSigningAndDebuggable(config)))));
};
module.exports.keepSharedTextFiles = keepSharedTextFiles;
module.exports.FILE_PATHS = FILE_PATHS;
