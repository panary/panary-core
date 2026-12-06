---
type: Domain Concept
title: POS-Mehrsprachigkeit — Sprache, Fallback, Parität der Sprachdateien
description: 'Die POS-Sprache steht pro Gerät in der Präferenz „language“ (Standard de), die Texte kommen aus de.json, en.json und tr.json; fehlt ein Schlüssel, zeigt der POS wegen fallbackLang de still Deutsch. Eine Spec erzwingt gleiche Schlüssel, der Bestelldialog samt Anpassen-Panel, Funktionsleiste, Infobox, Meldungen und Rückfragen hat dort keine festen Texte mehr.'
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

## Funktionsleiste

Seit [core#1598](https://github.com/panary/panary-core/issues/1598) kommen Blocktitel („Fertigungszeit“, „Tisch auswählen“, „Weitere Aktionen“),
Tastennamen („Sofort“, „{{value}} min“, „KEIN TISCH“, „KEIN PAGER“, „ABBRUCH“, „ÜBERSPRINGEN“, „Kombinieren“, „Bestellung leeren“), der Schrittkopf der
Abschlusskette und die Kachel-Art („Tisch“, „Pager“) aus `ORDER_DIALOG` (`STEP_*`, `SELECT_*`, `BUTTON_*`, `CLOSING_STEP_*`).

- Die Komponente übersetzt mit `#t(key, params)` (`TranslateService.instant`) **beim Aufbau der Ebene**. Ein Sprachwechsel bei offener Kasse
  ist nicht vorgesehen, die Ebene bleibt bis zum nächsten Aufbau in der alten Sprache.
- Die früheren Instanzfelder `_combineName`, `_deleteOrderName`, `_skipSauceName` und Verwandte sind Getter, damit sie nicht bei der Konstruktion
  festliegen.
- `closingStepViews()` aus `closing-flow.ts` bekommt die Beschriftungen als Parameter und bleibt frei von festen Texten.
- Die `_id` der Tasten (`productionTimeImmediate`, `noTables`, `… min`) sind Daten und bleiben.

### Specs

- `pos-i18n.testing.ts` im Bestelldialog liefert einen `TranslateService`-Stub, der die echten Sprachdateien liest (`posTranslateStub('de' | 'en' | 'tr')`).
  Der frühere Stub gab den Schlüssel zurück und hätte jede Spec mit deutschem Wortlaut gebrochen. Mit `de` beweisen die unveränderten Asserts, dass der
  deutsche Text wortgleich blieb. Fehlt ein Schlüssel, liefert der Stub ihn zurück, **ohne** Rückfall auf Deutsch.
- `order-dialog.component.spec.ts` („Funktionsleiste in der Gerätesprache“) baut die Ebenen auf `en` und `tr` auf und verbietet die deutschen Texte.
- `order-dialog-texte.spec.ts` liest den Quelltext: Kein `_functionBlockLabel`, `blockLabel`, `kindLabel`, `name:`, Namens-Getter, `setInfoBoxText(…)`
  oder `infoText:` bekommt ein Literal mit Buchstaben. Katalognamen (`setInfoBoxText(group.name)`) sind Daten und erlaubt.

## Infobox

Die Hinweise der Infobox (Fragen wie „Auf welchem Tisch befindet sich die Bestellung?“, Fehler wie „Bitte wählen Sie zunächst einen Artikel aus.“, Rückmeldungen wie
„Rabattcode … übernommen“) stehen unter `ORDER_DIALOG.INFO_*`. Der Wortlaut mit Platzhaltern (`{{name}}`, `{{number}}`, `{{count}}`) kommt über `#t(key, params)`.

- **Leerlauf-Text.** `IDLE_INFO_TEXT` ist keine Modulkonstante mehr, sondern `INFO_IDLE`. Das Feld `_infoBoxText` ist bis zum ersten Hinweis `null`, `infoBoxText`
  übersetzt beim Lesen. `#showNotice` vergleicht gegen die **aktuelle** Übersetzung (mit und ohne „!“), damit der Leerlauf-Text auf `en` und `tr` ebenso stumm
  bleibt wie auf `de`. Ein fester deutscher Vergleichstext würde dort als Hinweis aufpoppen.
- **Sperrgründe der Helfer.** `line-discount.ts` und `promo-code.ts` liefern keinen Text mehr, sondern `messageKey` (ein Schlüssel unter `ORDER_DIALOG`, ohne
  Präfix); die Komponente übersetzt ihn. Die Konstanten `LINE_DISCOUNT_BLOCKED_*` und `PROMO_CODE_BLOCKED_*` halten die Schlüssel, die Specs vergleichen sie
  weiter gegen die Gate-Ergebnisse. `extraNotModifierMessage(article, translate)` bekommt die Übersetzung als Funktion, damit die Helfer ohne `TranslateService`
  prüfbar bleiben.
- **Daten bleiben Daten.** Produkt-, Gruppen- und Katalognamen sowie Servermeldungen (`e.message` bei einer gescheiterten Vorbestellung) werden nicht übersetzt.
- **Spec.** `order-dialog.component.spec.ts` („Infobox in der Gerätesprache“) löst je Auslöser den Hinweis aus und erwartet auf `en` und `tr` den Text der
  Sprachdatei, der sich vom deutschen unterscheidet.

## Meldungen und Rückfragen

Seit Schritt 3 von [core#1598](https://github.com/panary/panary-core/issues/1598) hat der Bestelldialog keinen festen deutschen Text mehr, den ein Nutzer zu sehen bekommt.
Die Schlüssel stehen unter `ORDER_DIALOG` (`UNDO_*`, `TENANT_SUSPENDED`, `ORDER_PLACED`, `CODE_NOT_REDEEMED`, `CODE_REASON_*`, `DISCARD_*`, `CLEAR_*`,
`CUSTOMER_NOTICE_*`, `BLOCKING_NO_LOCATION`, `NUMPAD_AMBIGUOUS`).

- **Meldungen der globalen Ebene** (`#notifications`): „Rückgängig“ samt Text („Gelöscht: …“, „Menge: …“), „Konto gesperrt …“, „Bestellung abgeschickt“, die verweigerte
  Kassen-Freigabe (bestehender Schlüssel `PAYMENT_CASH_SESSION_DECLINED`) und „Rabattcode nicht eingelöst: …“. Die Meldung wird beim Auslösen übersetzt.
- **Grund der Code-Ablehnung.** `codeResultMessage` aus dem Rabatt-Datenzugriff liefert festen deutschen Text und bleibt für den Rabattcode-Dialog bestehen. Der
  Bestelldialog nimmt stattdessen `codeResultReasonKey(reason)` aus `promo-code.ts` (ein Schlüssel `CODE_REASON_*`, unbekannte Gründe fallen auf `CODE_REASON_DEFAULT`).
  `promo-code.spec.ts` beweist je Grund, dass der deutsche Text der Sprachdatei dem von `codeResultMessage` gleicht.
- **Rückfragen** („Bestellung verwerfen?“, „Bestellung leeren?“): Titel, Text und beide Tasten kommen aus der Sprachdatei, „Abbrechen“ aus `COMMON.CANCEL`.
- **Kundenhinweise** (`CUSTOMER_NOTICE_*`) und die **Sperre ohne Standort** (`blockingReason`) werden beim Aufbau bzw. in der berechneten Größe übersetzt, die Numpad-Anzeige
  beim Suchen. `ORDER_PLACED_MESSAGE` ist keine exportierte Konstante mehr, die Specs lesen den deutschen Text aus der Sprachdatei.
- **Spec.** Der Block „Meldungen und Rückfragen in der Gerätesprache“ löst jeden Auslöser auf `en` und `tr` aus; `order-dialog-texte.spec.ts` verbietet zusätzlich Literale in
  `#notifications.*(…)`, `label:`, `title:`, `message:`, `confirmText:` und `cancelText:` und prüft, dass jeder benutzte Schlüssel in allen drei Sprachen existiert.

## Bewusst nicht übersetzt

- Katalog- und Servertexte, Datenwerte (`EXTRA_TOPIC`, der Themenwert „Soße“ am Extra, der Namensrückfall „Rabatt“ im Rabatt-Snapshot der Bestellung) und `console`-Ausgaben.
- Bon und Küchenbon. Die Mengenschreibweise „×“ gegenüber „x“ ist eine eigene Entscheidung (core#1257, `amount-prefix.ts`).
- Andere Komponenten neben dem Bestelldialog: `promo-code-dialog.component.ts` zeigt weiter `codeResultMessage` mit festem deutschem Text.
