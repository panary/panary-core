# Integrationen

Externe Integrationen — APIs, Provider, Protokolle, Fehlerbehandlung
(`type: Architecture` oder `Reference`).

* [Print-Server-API](print-server-api.md) - Referenz der Print-Server-Schnittstelle am Edge — Aufrufer, Ziel-Host und Fehler-Events, der mitgelieferte MQTT-Broker, die ESC/POS-Encoder-Library samt der in Dots gemessenen Zentrierungsfalle bei Font B, das Rendern je Zieldrucker, die Druckerrolle, die über Küchenbon oder vollständige Quittung entscheidet, der Zeichensatz je Drucker samt Transliteration typografischer Zeichen die abschaltbare Währungsangabe auf dem Bestellbon, die Betragsspalte in Font-B-Tabellen und die Mengen- und Nummernspalte der Bon-Positionen.
* [Tauri Update-Server-Einrichtung](tauri-update-server-einrichtung.md) - Einrichtung des Tauri-Auto-Update-Systems für Windows und macOS: Ed25519-Signatur-Schlüsselpaar, Apple-Signing und Notarisierung, GitHub-Actions-Release-Workflow mit latest.json und Update-Prüfung samt Installation in der POS-App.
* [TSE-Port + Simulator (KassenSichV-Fiskalisierung)](tse-integration.md) - Provider-agnostischer TsePort mit deterministischem Simulator-Adapter samt Fault-Injection für den KassenSichV-Ausfallpfad und fail-closed Provider-Auflösung im Bootstrap.
