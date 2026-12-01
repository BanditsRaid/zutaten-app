/* Strichcode-Scanner (EAN-13/EAN-8/UPC).
 * Android/Chrome: eingebauter BarcodeDetector.
 * iPhone/Safari & Co.: ZXing aus vendor/zxing.min.js (wird erst bei Bedarf geladen).
 */
(function (root) {
  'use strict';

  let zxingPromise = null;
  function loadZXing() {
    if (root.ZXing) return Promise.resolve(root.ZXing);
    if (!zxingPromise) {
      zxingPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'vendor/zxing.min.js';
        s.onload = () => resolve(root.ZXing);
        s.onerror = () => { zxingPromise = null; reject(new Error('Scanner-Bibliothek konnte nicht geladen werden')); };
        document.head.append(s);
      });
    }
    return zxingPromise;
  }

  let zReader = null, zHints = null;
  /** Strichcode aus einem Canvas lesen (ZXing). Gibt den Text oder null zurück. */
  async function decodeCanvas(canvas) {
    const Z = await loadZXing();
    if (!zReader) {
      zHints = new Map();
      zHints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
      zHints.set(Z.DecodeHintType.TRY_HARDER, true);
      zReader = new Z.MultiFormatReader();
    }
    try {
      const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
      return zReader.decode(bmp, zHints).getText();
    } catch (e) {
      return null;   // in diesem Bild kein Strichcode
    }
  }

  async function nativeDetector() {
    if (!('BarcodeDetector' in root)) return null;
    try {
      const supported = await root.BarcodeDetector.getSupportedFormats();
      const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter(f => supported.includes(f));
      return formats.length ? new root.BarcodeDetector({ formats }) : null;
    } catch (e) { return null; }
  }

  /**
   * Kamera starten und scannen. onCode(code) wird einmal aufgerufen, danach stoppt der Scanner.
   * Gibt eine stop()-Funktion zurück.
   */
  async function start(video, onCode) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Kamera wird hier nicht unterstützt (HTTPS nötig).');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.setAttribute('playsinline', '');
    video.muted = true;
    video.srcObject = stream;
    await video.play();

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stream.getTracks().forEach(t => t.stop());
      video.srcObject = null;
    };

    const native = await nativeDetector();
    let detect;
    if (native) {
      detect = async () => { const r = await native.detect(video); return r.length ? r[0].rawValue : null; };
    } else {
      await loadZXing();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      detect = async () => {
        const w = video.videoWidth, h = video.videoHeight;
        if (!w || !h) return null;
        // nur den mittleren Streifen auswerten (dort liegt der Zielrahmen) -> schneller
        const sh = Math.round(h * 0.5), sy = Math.round((h - sh) / 2);
        canvas.width = w; canvas.height = sh;
        ctx.drawImage(video, 0, sy, w, sh, 0, 0, w, sh);
        return decodeCanvas(canvas);
      };
    }

    const loop = async () => {
      if (stopped) return;
      let code = null;
      try { code = await detect(); } catch (e) { /* weiter versuchen */ }
      if (stopped) return;
      if (code && /^\d{8,14}$/.test(code)) { stop(); onCode(code); return; }
      setTimeout(loop, 120);
    };
    loop();
    return stop;
  }

  root.ZutatenScanner = { start, decodeCanvas, loadZXing };
})(window);
