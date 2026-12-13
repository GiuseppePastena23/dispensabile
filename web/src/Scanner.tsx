import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

type Props = {
  onResult: (code: string) => void;
  onClose: () => void;
};

export default function Scanner({ onResult, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const doneRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const handleResult = useCallback(
    (code: string) => {
      if (doneRef.current) return;
      doneRef.current = true;
      controlsRef.current?.stop();
      onResult(code);
    },
    [onResult],
  );

  useEffect(() => {
    let disposed = false;

    (async () => {
      // I telefoni danno la fotocamera solo su https o su localhost.
      if (!window.isSecureContext) {
        setError('La fotocamera richiede una connessione sicura (https). Apri l\'app con il link del tunnel.');
        return;
      }

      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ]);
        const video = videoRef.current;
        if (!video) return;

        // Cerco i formati dei prodotti e insisto di più su ogni fotogramma.
        const hints = new Map<any, any>();
        hints.set(DecodeHintType.TRY_HARDER, true);
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.ITF,
        ]);

        const reader = new BrowserMultiFormatReader(hints);
        // Camera posteriore e buona risoluzione: i codici piccoli si leggono meglio.
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } },
          video,
          (result) => {
            if (result) handleResult(result.getText());
          },
        );

        if (disposed) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
      } catch {
        if (!disposed) setError('Fotocamera non disponibile. Scrivi il codice qui sotto.');
      }
    })();

    return () => {
      disposed = true;
      controlsRef.current?.stop();
    };
  }, [handleResult]);

  // Il codice si può sempre scrivere a mano, anche senza fotocamera.
  function submitCode(event: FormEvent) {
    event.preventDefault();
    const clean = code.replace(/\D/g, '');
    if (clean.length < 6) {
      setError('Il codice deve avere almeno 6 cifre.');
      return;
    }
    setError(null);
    onResult(clean);
  }

  return (
    <div className="scan-overlay">
      {!error && (
        <div className="scan-frame">
          <video ref={videoRef} playsInline muted />
          <div className="scan-line" aria-hidden="true" />
        </div>
      )}
      <p className="scan-hint">{error ?? 'Inquadra il codice a barre'}</p>
      <form className="scan-manual" onSubmit={submitCode}>
        <input
          type="text"
          inputMode="numeric"
          placeholder="oppure scrivi il codice a mano"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          aria-label="Codice a barre a mano"
        />
        <button type="submit" className="btn tonal" disabled={!code.trim()}>
          Usa
        </button>
      </form>
      <button type="button" className="btn ghost wide" onClick={onClose}>
        Chiudi
      </button>
    </div>
  );
}
