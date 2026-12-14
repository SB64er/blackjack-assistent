# pdf.js (Mozilla) – PDF-Leser für Yumekos Study-Lernen

- Herkunft: npm-Paket `pdfjs-dist` Version 4.10.38, Ordner `legacy/build` (für ältere Safari-/iPad-Versionen)
- Dateien: `pdf.min.mjs` → `pdf.min.js`, `pdf.worker.min.mjs` → `pdf.worker.min.js` (nur umbenannt, damit jeder Webserver sie als JavaScript ausliefert; Inhalt unverändert)
- Lizenz: Apache License 2.0 (siehe `LICENSE`), kostenlos, läuft vollständig lokal im Browser
- Wird erst geladen, wenn ein PDF eingelesen wird, und danach vom Service Worker offline gespeichert.
