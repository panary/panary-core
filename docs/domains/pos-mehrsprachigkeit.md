---
type: Domain Concept
title: POS-Mehrsprachigkeit — Sprache, Fallback, Parität der Sprachdateien
description: 'Die POS-Sprache steht pro Gerät in der Präferenz „language“ (Standard de), die Texte kommen aus de.json, en.json und tr.json; fehlt ein Schlüssel, zeigt der POS wegen fallbackLang de still Deutsch. Eine Spec erzwingt gleiche Schlüssel, der Bestelldialog samt Anpassen-Panel hat keine festen Texte mehr.'
tags: [pos, i18n, orders]
status: stable
generated: { by: claude-code/sonnet-5.5, at: 2026-12-06T00:30:00Z }
---

# POS-Mehrsprachigkeit

Seit [core#1585](https://github.com/panary/panary-core/issues/1585). Auslöser: Am Terminal eines Pilotkunden stand
die Sprache auf Englisch, der Bestelldialog zeigte „Order“ und „Customize“ neben den fest verdrahteten Texten
„ANPASSEN“, „gilt für 2×“, „Zutaten“ und „ABBRECHEN“.

## Wo die Sprache liegt

- Die Wahl trifft die Bedienung unter Einstellungen → Sprache. `LanguageService`
  (`libs/shared/data-access/src/lib/services/language.service.ts`) speichert sie als Präferenz `language` am **Gerät**,
  Standard `de`. Sie ist keine Eigenschaft des Mitarbeiters oder der Filiale.
- Die Texte stehen in `apps/pos-client/src/assets/i18n/de.json`, `en.json` und `tr.json`. `de.json` ist die Vorlage.
- `fallbackLang: 'de'` (`apps/pos-client/src/app/app.config.ts`): Fehlt ein Schlüssel in `en` oder `tr`, zeigt der POS
  **still Deutsch**. Das sieht aus wie eine fehlende Übersetzung und löst keinen Fehler aus.

## Parität der Sprachdateien

`libs/apps/pos-client/shell/src/lib/i18n-paritaet.spec.ts` vergleicht die Schlüsselpfade der drei Dateien und schlägt an,
wenn einer in einer Sprache fehlt oder überzählig ist. Sie prüft **Schlüssel, nicht Werte**: Ein aus `de` kopierter
englischer Text fällt nicht auf.

Neue Texte also immer in alle drei Dateien. Deutscher Wortlaut bleibt der Maßstab; Gedankenstriche (—) sind in POS-Texten
verboten (`pnpm pos-gedankenstrich:gate`, [code-style.md §9.2](../../.claude/rules/code-style.md)).

## Was nie übersetzt wird

Diese Werte sehen wie Texte aus, sind aber **Daten**. Wer sie übersetzt, ändert gespeicherte Bestellungen und Filter.

| Wert | Wo | Warum Datenwert |
|---|---|---|
| `EXTRA_TOPIC = 'Extras'` | `product-customize.ts` | wird als `topic` des Modifiers gespeichert und dient als Filter |
| `REMOVED_INGREDIENT_PREFIX = 'Ohne '` | `product-customize.ts` | Präfix im Namen des Modifiers, der eine abgewählte Zutat markiert |
| `ALL_MODIFIERS_GROUP_NAME` | `product-customize.ts` | nur Rückfallname im Modell; das Panel erkennt die Gruppe an `ALL_MODIFIERS_GROUP_ID` und zeigt die übersetzte Überschrift |
| Namen von Produkten, Zutaten, Gruppen | Katalog | gehören dem Kunden, nicht der App |

## Bestelldialog und Anpassen-Panel

- `buildCustomizeModel` liefert `summary` **strukturiert** (`{ kind: 'removed' | 'extra', name, amount }[]`). Die Funktionen
  bleiben frei von Angular; das Panel setzt die Teile mit `CUSTOMIZE_SUMMARY_WITHOUT` und `CUSTOMIZE_SUMMARY_EXTRA` zusammen.
- Die Lösen-Taste bekommt vom Dialog nur die Zahl (`releaseCount()`); die lange und die kurze Form kommen aus
  `CUSTOMIZE_RELEASE` und `CUSTOMIZE_RELEASE_SHORT`. Das frühere `replace('herauslösen', 'lösen')` wirkte nur auf Deutsch.
- Zahlen stehen als Parameter im Text (`{{count}}`), damit Wortstellung und Zahl je Sprache frei sind.
- Neue Schlüssel liegen unter `ORDER_DIALOG` (`CUSTOMIZE_*`, `WITHOUT`, `COMBINE`, `DINE_INSIDE` und weitere); Beschriftungen,
  die schon anderswo existieren, werden wiederverwendet (`COMMON.CANCEL`, `ORDER_DIALOG.STEP_SKIPPED`, `ORDER_DIALOG.OPTIONS`).
- Der Rendertest `apps/pos-client/src/app/anpassen-panel-sprache.spec.ts` rendert das Panel mit den echten Sprachdateien auf
  `en` und `tr` und verbietet die heute deutschen Texte. Er liegt im pos-client, weil nur dessen Builder Signal-Inputs für
  `TestBed` kompiliert; der Vitest der Lib läuft im Node-JIT.

## Noch nicht übersetzt

Laufzeittexte in `order-dialog.component.ts` (Funktionsblock-Kacheln, Hinweisleiste über `setInfoBoxText`, Tasten wie
„Sofort“, „KEIN TISCH“, „ABBRUCH“), über 40 Stellen. Bon und Küchenbon gehören nicht dazu. Die Mengenschreibweise „×“
gegenüber „x“ ist eine eigene Entscheidung (core#1257, `amount-prefix.ts`).
