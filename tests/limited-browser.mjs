// Some browsers run with strict security settings. This takes away the features those turn off that a page could lean on, so the
// tests fail if the app does. The list follows the strictest set of limits in WebKit's source, plus WebAssembly.
export function limitBrowser() {
  const off = ['WebAssembly', 'indexedDB', 'caches', 'CacheStorage', 'FileReader', 'Notification', 'PushManager', 'AudioContext', 'RTCPeerConnection', 'WebTransport',
    'speechSynthesis', 'SpeechRecognition', 'webkitSpeechRecognition', 'XSLTProcessor', 'WebGLRenderingContext', 'WebGL2RenderingContext', 'FileSystemHandle', 'VideoDecoder', 'VideoEncoder'];
  for (const name of off) delete globalThis[name];
  for (const name of ['locks', 'serviceWorker', 'gpu', 'mediaDevices', 'share', 'canShare']) delete Navigator.prototype[name];
  if (globalThis.StorageManager) delete StorageManager.prototype.getDirectory;
}
