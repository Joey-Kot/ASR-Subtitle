export const entries = {
  background: 'src/extension/background.ts',
  offscreen: 'src/extension/offscreen.ts',
  content: 'src/extension/content.ts',
  options: 'src/extension/options/index.ts',
  'encoder.worker': 'src/audio/encoder.worker.ts',
}
export const assets = {
  LICENSE: 'LICENSE',
  NOTICE: 'NOTICE',
  'manifest.json': 'src/extension/manifest.json',
  'offscreen.html': 'src/extension/offscreen.html',
  'reader.worklet.js': 'src/audio/reader.worklet.js',
  'options.html': 'src/extension/options/index.html',
  'options.css': 'src/extension/options/options.css',
  'samples/en.wav': 'assets/samples/en.wav',
  'samples/zh.wav': 'assets/samples/zh.wav',
  'samples/NOTICE.txt': 'assets/samples/NOTICE.txt',
}

export const iconSizes = [16, 32, 48, 128]
export const archiveFiles = [
  ...Object.keys(assets),
  ...Object.keys(entries).map((name) => name + '.js'),
  ...iconSizes.map((size) => 'icons/' + size + '.png'),
]

// Keep versioned local builds and permanent GitHub download links.
export function archiveName(version, stable = process.argv.includes('--stable-name')) {
  return stable ? 'asr-subtitle.zip' : 'asr-subtitle-' + version + '.zip'
}
