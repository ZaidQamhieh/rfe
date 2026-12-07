// Patches the share library's Android module (in node_modules). Run by `npm install`/`npm ci` and again by the config
// plugin at prebuild, so a reinstall cannot silently ship the unpatched source.
//  - Every shared file is copied into its own folder under cache/rfe-shared: internal storage paths cannot be read without
//    storage permission, two files with one name must not overwrite each other, and a failed copy leaves nothing behind.
//  - Media documents (Files > Images, Videos, Audio) are copied from their own address.
//  - Copying runs off the main thread, once per file. Copies older than a day are removed when the next share arrives.
/* global __dirname */
const fs = require('fs');
const path = require('path');

const SOURCE = 'android/src/main/java/expo/modules/shareintent/ExpoShareIntentModule.kt';
const MARKER = '// RFE share patch 2\n';

const EDITS = [
  [
    '        private var instance: ExpoShareIntentModule? = null\n',
    `        private var instance: ExpoShareIntentModule? = null
        private val rfeShareCopies = java.util.concurrent.Executors.newSingleThreadExecutor()
`,
  ],
  [
    '            var mediaWidth: String? = null;\n',
    `            val rfePath = instance?.getAbsolutePath(uri)
            var mediaWidth: String? = null;
`,
  ],
  ['if (mimeType.startsWith("video/")) {', 'if (mimeType.startsWith("video/") && rfePath != null) {'],
  ['retriever.setDataSource(instance?.getAbsolutePath(uri))', 'retriever.setDataSource(rfePath)'],
  ['"filePath" to instance?.getAbsolutePath(uri),\n                    "fileName" to fileName,', '"filePath" to rfePath,\n                    "fileName" to fileName,'],
  [
    '                // files / medias\n',
    `                // files / medias
                rfeShareCopies.execute { try {
                instance?.context?.cacheDir?.let { cache ->
                    File(cache, "rfe-shared").listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000L }?.forEach { it.deleteRecursively() }
                }
`,
  ],
  [
    `                    notifyError("Invalid action for file sharing: " + intent.action)
                }
`,
    `                    notifyError("Invalid action for file sharing: " + intent.action)
                }
                } catch (e: Exception) {
                    instance?.sendEvent("onError", mapOf("value" to "cannot read the shared files: \${e.message}"))
                } }
`,
  ],
  ['Environment.getExternalStorageDirectory().toString() + "/" + split[1]', 'getDataColumn(uri, null, null) // RFE: copied, the app cannot read the path'],
  [
    "} else if (isMediaDocument(uri)) {\n                    val docId = DocumentsContract.getDocumentId(uri)\n                    val split = docId.split(\":\".toRegex()).dropLastWhile { it.isEmpty() }.toTypedArray()\n                    val type = split[0]\n\n                    var contentUri: Uri? = null\n                    when (type) {\n                        \"image\" -> contentUri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI\n                        \"video\" -> contentUri = MediaStore.Video.Media.EXTERNAL_CONTENT_URI\n                        \"audio\" -> contentUri = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI\n                    }\n\n                    if (contentUri == null) return null\n\n                    val selection = \"_id=?\"\n                    val selectionArgs = arrayOf(split[1])\n                    return getDataColumn(contentUri, selection, selectionArgs)\n",
    `} else if (isMediaDocument(uri)) {
                    // RFE: a copy from the MediaStore collection ignores the _id selection; the document itself opens.
                    return getDataColumn(uri, null, null)
`,
  ],
  [
    `            resolver.openInputStream(uri)?.use { input ->
                FileOutputStream(targetFile).use { fileOut ->
                    input.copyTo(fileOut)
                }
            }
            return targetFile.path
`,
    `            // RFE: one folder per copy, so two files with one name never overwrite each other.
            val folder = File(context.cacheDir, "rfe-shared/" + java.util.UUID.randomUUID())
            val copy = File(folder, targetFile!!.name)
            try {
                folder.mkdirs()
                val input = resolver.openInputStream(uri) ?: throw java.io.IOException("no content")
                input.use { from -> FileOutputStream(copy).use { to -> from.copyTo(to) } }
            } catch (e: Exception) {
                folder.deleteRecursively()
                throw e
            }
            return copy.path
`,
  ],
];

/** Returns the library's module source patched. Throws when an expected line is missing or no longer unique. */
function patchShareModule(source) {
  if (source.startsWith(MARKER)) return source;
  let out = source;
  for (const [anchor, replacement] of EDITS) {
    if (out.split(anchor).length !== 2) {
      throw new Error(`patchShareLibrary: expo-share-intent changed (or holds an older patch; reinstall it): ${anchor.trim().split('\n')[0]}`);
    }
    out = out.replace(anchor, () => replacement);
  }
  return MARKER + out;
}

/** Patches the installed library under [projectRoot]. */
function applyShareLibraryPatch(projectRoot) {
  const root = path.dirname(require.resolve('expo-share-intent/package.json', { paths: [projectRoot] }));
  const file = path.join(root, SOURCE);
  fs.writeFileSync(file, patchShareModule(fs.readFileSync(file, 'utf8')));
}

module.exports = { patchShareModule, applyShareLibraryPatch };

if (require.main === module) applyShareLibraryPatch(path.join(__dirname, '..'));
