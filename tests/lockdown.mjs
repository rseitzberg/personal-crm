// The owner's iPhone is in Lockdown Mode. This takes away the browser features it turns off that a page could lean on, so the
// tests fail if the app does. From "disableInLockdownMode" in WebKit's UnifiedWebPreferences.yaml, plus WebAssembly.
export function lockdown() {
  const off = ['WebAssembly', 'indexedDB', 'caches', 'CacheStorage', 'FileReader', 'Notification', 'PushManager', 'AudioContext', 'RTCPeerConnection', 'WebTransport',
    'speechSynthesis', 'SpeechRecognition', 'webkitSpeechRecognition', 'XSLTProcessor', 'WebGLRenderingContext', 'WebGL2RenderingContext', 'FileSystemHandle', 'VideoDecoder', 'VideoEncoder'];
  for (const name of off) delete globalThis[name];
  for (const name of ['locks', 'serviceWorker', 'gpu', 'mediaDevices', 'share', 'canShare']) delete Navigator.prototype[name];
  if (globalThis.StorageManager) delete StorageManager.prototype.getDirectory;
}
