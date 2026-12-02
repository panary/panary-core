---
type: ADR
title: 'Die Art einer Optionsgruppe steht in einem eigenen Feld, nicht im Gruppennamen'
description: 'Ob eine Auswahlgruppe eines Menüs Beilage, Getränk oder Extra ist, steht im optionalen Feld `kind` an der Gruppe. Der Helfer `menuOptionGroupKind` liefert die wirksame Art: das Feld, sonst die bisherige Erkennung am Namen. Kasse und Steuerprüfung lesen beide über ihn. Der Gruppenname wird als Snapshot `optionGroupName` an der Bestellzeile gespeichert.'
tags: [products, orders, menue, schema]
status: stable
decision: accepted
generated: { by: claude-code/sonnet-5.5, at: 2026-12-03T00:00:00Z }
---

# ADR 0073 — Art einer Optionsgruppe statt Namenserkennung

> **Entschieden am 2026-12-02** von Michael (Anker panary/panary-core#1568, Schritt A: panary/panary-core#1569).

## Problem

Die Kasse ordnet die Auswahlgruppen eines Menüs allein über den Gruppennamen einem Platz zu (`menuOptionGroupSlot`,
„Beilage“ und „Getränk“ als Namensbestandteil), `roleFromGroupName` tut es für die Rolle an `components[]` etwas anders
([ADR 0072](0072-menue-steuerregeln-als-feste-pruefung.md), core#1455). Ein Anwender sieht das nirgends: Eine Gruppe
„Salat“ wird nie Beilage, eine zweite Gruppe „Beilage 2“ überschreibt die erste. Mehrere Beilagen je Menü brauchen
eine Art, die unabhängig vom Namen ist, und der Gruppenname braucht eine Datenquelle an der Bestellzeile, weil die
Snapshot-Regel (core#1235) ein Nachschlagen im Katalog verbietet.

## Entscheidung

1. **Feld `kind` an `optionGroupSchema`** (`libs/domains/products/domain/src/lib/product.schema.ts`): optional,
   `StringEnum(['side', 'drink', 'extra'])`. Der Name ist reine Anzeige. `sauce` bleibt der Rolle an der Bestellzeile
   vorbehalten; eine wählbare Art „Soße“ ist nicht Teil dieses Vorhabens.
2. **Helfer `menuOptionGroupKind(group)`** (`menu-option-group-slot.ts`): das Feld, wenn gesetzt, sonst
   `menuOptionGroupSlot(name) ?? 'extra'`. Ein unbekannter Wert zählt als nicht gesetzt, damit ein neuerer Stand in
   einem älteren Edge nichts Falsches bucht. Der Fallback bildet die Kasse von heute exakt nach (ohne „getraenk“); die
   Abweichung zu `roleFromGroupName` bleibt eine eigene Entscheidung (core#1455).
3. **Kasse und Steuerprüfung gehen beide über den Helfer** (`selectOptionGroupItem`, Regel 1 von `checkMenuTax`), wie
   ADR 0072 Entscheidung 3 es verlangt: dieselbe Erkennung an Kasse und Prüfung. Das Edge-Admin-Formular reicht `kind`
   an die Prüfung durch und behält es beim Kopieren einer Gruppe.
4. **Snapshot `optionGroupName`** (optional, höchstens 120 Zeichen) an `lineComponentSchema`: der Gruppenname zum
   Buchungszeitpunkt. Dieser Schritt schreibt ihn noch nicht (Schritt Kasse des Ankers).
5. **Kein Backfill, keine Migration.** `optionGroups` liegt am Edge als JSON-Spalte. Bestehende Gruppen ohne Feld
   verhalten sich exakt wie vorher; der Fallback auf den Namen ersetzt eine Datenmigration.

## Konsequenzen

- Dieser Schritt ändert kein Verhalten: Noch trägt keine Gruppe `kind`, und niemand schreibt `optionGroupName`.
- **Rollout-Reihenfolge:** core-Lib-Release → cloud-Pin-Bump → Edge-/POS-Release. Ein Edge, der `optionGroupName`
  schreibt, an eine Cloud ohne Pin-Bump würde am Sync endgültig abgelehnt (gleiche Lage wie `componentExternalId`).
- Das Abschalten des Namens-Fallbacks wäre ein eigenes Vorhaben mit Datenmigration.
- Zwischenstand, sobald die Cloud `kind` setzt und bevor der Schritt Kasse ausgerollt ist: Eine Gruppe mit
  `kind: 'side'` bucht die Kasse schon in den Beilagen-Platz, zwei Beilagen-Gruppen überschreiben sich aber weiter.
- Der Hinweistext `GROUP_AS_SIDE_OR_DRINK` („Gruppe als Beilage oder Getränk benennen“) wird mit `kind` unpassend und
  wird in den Folgeschritten angepasst.

Verwandt: [ADR 0072](0072-menue-steuerregeln-als-feste-pruefung.md), [ADR 0004](0004-order-bundle-pricing-modell.md).
