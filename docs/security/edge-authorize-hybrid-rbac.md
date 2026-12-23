---
type: Architecture
title: Edge-authorize — Hybrid-RBAC (hasEffectivePermission) + explizites Method-Mapping
description: Edge-authorize()-Hook setzt Hybrid-RBAC via hasEffectivePermission durch — explizites Method-Mapping, MANAGE-only-Fallback und Wegfall der SYSTEM-Wildcard.
tags: [users, shared-backend, rbac]
status: stable
generated: { by: claude-code/historic, at: 2026-07-06T00:00:00Z }
---

# Edge-authorize auf Hybrid-RBAC (Stufe 3.2 des Qualitäts-Reviews)

## Problem

Der Edge-`authorize()`-Hook (`libs/shared/backend/src/hooks/authorize.hook.ts`,
konsumiert von `api-edge` per Service-Hook-Chain UND global via
`secureByDefault`) hatte drei Schwächen gegenüber dem Cloud-Pendant:

1. **Grants wirkungslos:** Es wurde ausschließlich die Rollen-Matrix geprüft
   (`checkRule`). Vergebene Pro-User-Grants (`grant:<resource>:<action>` im
   `user.permissions`-Array, siehe [Granulare Berechtigungen](granulare-berechtigungen-helper.md))
   wurden am Edge NICHT durchgesetzt — obwohl `permissions` bereits zum Edge
   synchronisiert wird.
2. **Stilles READ für unbekannte Custom-Methods:** Der `default`-Zweig des
   Method-Mappings fiel auf `AppAction.READ` zurück. `checkin`/`checkout`/
   `verifyPin`/`openAuthorized`/`preflight`/… liefen dadurch mit dem
   READ-Recht der jeweiligen Ressource durch — jede künftige mutierende
   Custom-Method wäre automatisch mit READ freigeschaltet gewesen.
3. **SYSTEM-Wildcard:** Eine Matrix-Regel `{ resource: SYSTEM, ... }` matchte
   JEDE Ressource. `TENANT_TECHNICIAN` (SYSTEM: MANAGE) kam damit am Edge
   überall durch — die Cloud kennt diese Wildcard nicht (Drift).

## Entscheidung

Der Edge-Hook nutzt jetzt dieselben Bausteine wie der Cloud-Hook:

- **`hasEffectivePermission(role, permissions, resource, action)`**
  (`@panary/users/domain`) — Rolle (Matrix) ODER additiver Grant, EINE Quelle
  der Wahrheit mit Cloud-Backend und Frontend-`can()`.
- **Explizites `METHOD_TO_ACTION`-Mapping** für alle Edge-Custom-Methods
  (`convert`, `openDay`/`closeDay`/`refreshClosingStatus`, `reEnqueue`,
  `verifyPin`→READ, `checkin`/`checkout`/`startBreak`/`endBreak`→UPDATE,
  `openAuthorized`→CREATE, `preflight`→READ, `startBootstrap`/`syncNow`/`reloadUsers`/`retryBootstrap`→UPDATE).
- **MANAGE-only-Fallback:** Unbekannte Methoden mappen auf den Methodennamen
  als Action (Cloud-Semantik) — das matcht nur `MANAGE`-Regeln. Jede neue
  Custom-Method MUSS explizit gemappt werden, sonst 403 für Nicht-MANAGE-Rollen.
- **Kein SYSTEM-Wildcard mehr** (Cloud-Semantik von `roleRuleMatches`).
- **`normalizePermissions`:** SQLite speichert `permissions` als JSON-Text;
  defensives Parsen, falls ein Aufrufpfad das Feld un-geparst durchreicht.

### Zeiterfassungs-Sonderfall (CAN_CLOCK_IN)

`checkin`/`checkout`/`startBreak`/`endBreak` mutieren User + working-times →
fachlich UPDATE (wie im Cloud-Mapping). `DEVICE_POS`/`DEVICE_TABLET` stempeln
Mitarbeiter aber über das Geräte-JWT und haben bewusst KEIN `users:UPDATE`
(das würde beliebige User-Patches erlauben). Für genau diese vier Methoden auf
der `users`-Ressource genügt daher alternativ die fachliche
**`CAN_CLOCK_IN`-Ability** — geprüft über den neuen Helper
`hasEffectiveAbility(role, permissions, ability)` (`@panary/users/domain`):
Ability-String in der Rollen-Matrix ODER im `user.permissions`-Array.

### Additive Matrix-Kompensation (Wildcard-Wegfall)

Ressourcen, die `TENANT_TECHNICIAN` vorher nur über die SYSTEM-Wildcard
erreichte, sind jetzt explizit eingetragen (rein additiv, Cloud-kompatibel):

| Rolle | Neu | Grund |
|---|---|---|
| `TENANT_TECHNICIAN` | `log-export: READ` | Log-Export-Diagnose (Owner/Manager hatten es bereits) |
| `TENANT_TECHNICIAN` | `organizations: READ` | Organisations-/Location-Auswahl beim Device-Pairing |
| `TENANT_TECHNICIAN` | `fiscal-counters: READ` | Fiskal-Zähler-Prüfung (neue `AppResource.FISCAL_COUNTERS`) |
| `TENANT_OWNER` | `fiscal-counters: READ` | Parität: Owner darf eigene Fiskal-Daten prüfen (Receipts liest er ohnehin) |

`fiscal-counters` wird weiterhin ausschließlich intern geschrieben
(issue-receipt-Hook, `provider: undefined` → authorize-Bypass).

## Konsequenzen

- **Grants gelten jetzt auch am Edge:** z. B. `TENANT_STAFF` +
  `grant:incoming-goods:manage` kommt durch; ohne Grant → 403. Verhalten ist
  identisch zur Cloud (gleicher Helper).
- **Bewusste Tightenings** (kein Flow betroffen, aber Verhaltensänderung):
  - `TENANT_TECHNICIAN` kann extern keine `receipts` mehr anlegen/löschen
    (vorher via Wildcard möglich; jetzt READ+UPDATE wie in der Matrix
    dokumentiert — Belege sind append-only).
  - `PLATFORM_ADMIN`/`PLATFORM_SUPPORT` verlieren die Edge-Wildcard —
    Plattform-Identitäten existieren am Edge ohnehin nicht (kein Sync von
    Memberships mit `tenantId: null`); `PLATFORM_OWNER`-Bypass bleibt.
  - Zeiterfassung via `PLATFORM_ADMIN`/`PLATFORM_SUPPORT` (users:READ) ist
    nicht mehr möglich — war nie ein Produkt-Flow.
- **Tote Mappings entfernt:** `startClosing`/`cancelClosing`/`reAggregate`/
  `exportDsfinvk`/`printZBon` sind KEINE Edge-Methoden (Cloud-only am
  `business-day-reports`- bzw. `receipts-export`-Service; die Cloud nutzt
  ihren eigenen Hook). Falls sie je am Edge landen, greift der
  MANAGE-only-Fallback bis zum expliziten Mapping.
- **Cloud-Folgearbeit:** `hasEffectiveAbility` ist neue Core-API — für die
  Cloud erst nach dem nächsten Core-Release/Pin-Bump nutzbar (Option A).
  Der Cloud-Hook mappt `checkin` etc. heute hart auf UPDATE ohne
  Ability-Alternative; falls POS-Geräte im Cloud-Direct-Modus stempeln
  sollen, denselben Sonderfall dort nachziehen.

## Nachtrag 2026-08-04 — der Hook war nicht der einzige Prüfpunkt

Problem 1 („Grants wirkungslos") existierte ein zweites Mal, an einer Stelle,
die der Umbau nicht erfasst hat: `printServerAuthorize`
(`apps/api-edge/src/print-server/auth.middleware.ts`). Die `/print-server/*`-
Endpunkte sind **rohe Koa-Middleware** und laufen weder durch die
Feathers-Hook-Chain noch durch `secureByDefault` — sie hatten ihre eigene
Matrix-Auswertung über `RolePermissions` behalten und ignorierten Grants
weiterhin. Umgestellt auf `hasEffectivePermission`, damit dieselbe Quelle der
Wahrheit gilt.

Merksatz für künftige Arbeit: **Wer einen zentralen Sicherheits-Helper
umstellt, muss nach Konsumenten ausserhalb der Hook-Chain suchen.** Ein
`grep` auf `RolePermissions` findet sie; die Hook-Registrierung nicht.

Beim selben Anlass korrigiert: `TENANT_MANAGER` hatte
`PRINT_SERVER: [READ, UPDATE]` und konnte den Print-Server damit starten und
stoppen, aber keinen Bon drucken — `/print-order` verlangt CREATE. Jetzt
`MANAGE`. `TENANT_STAFF` bleibt bewusst ohne Druckberechtigung; POS-Geräte
drucken über ihre Device-Rolle (`DEVICE_POS`/`DEVICE_KDS`: CREATE).

Verschärfend war, dass beide Abweisungen (401/403) nichts loggten und
`/print-server/*` nicht durch `canonicalLog` läuft — ein 403 war im Edge-Log
unsichtbar. Ergänzt als `print-server.unauthenticated` und
`print-server.forbidden`.

## Nachtrag 2026-09-18 — der Print-Pfad fragte die Matrix mit der falschen Rolle

Der Umbau von 2026-08-04 stellte `printServerAuthorize` auf
`hasEffectivePermission` um — richtig ausgewertet wurde damit aber eine Rolle,
die nie die des Schlüssels war. `printServerAuth` baute den virtuellen
Geräte-User aus `keyRecord.deviceRole`, und dieses Feld existiert auf einem
`apikeys`-Record **nicht**: `apikeySchema` kennt nur `role` und ist
`additionalProperties: false`. `deviceRole` entsteht erst eine Ebene weiter, auf
der Socket-Connection (`channels.ts:83` setzt `deviceRole: apiKeyRecord.role`) —
der Name war von dort übernommen, der Zugriff ging ins Leere.

Der Ausdruck war deshalb ausnahmslos `undefined`, und der anschließende
`|| DEVICE_POS`-Fallback machte aus **jedem** Schlüssel ein POS-Gerät. Die
Rechteprüfung lief, sie beantwortete nur immer dieselbe Frage.

### Was das praktisch hieß

| Schlüssel-Rolle | vorher | jetzt |
| --- | --- | --- |
| `DEVICE_POS`, `DEVICE_KDS` | druckt (Fallback) | druckt (Matrix, `PRINT_SERVER: CREATE`) |
| `DEVICE_TABLET`, `DEVICE_KIOSK` | druckt (Fallback) | druckt — die Matrix-Einträge kamen mit diesem Fix dazu |
| `TENANT_*`, `PLATFORM_OWNER` als Schlüssel-Rolle | nur POS-Rechte | ihre echten Rechte, inkl. `PLATFORM_OWNER`-Bypass |

`DEVICE_TABLET` entsteht auf dem Standardweg: `apps/api-edge/src/services/apikeys/apikeys.schema.ts`
leitet `role` aus `device.type` ab (`kds` → `DEVICE_KDS`, `tablet` →
`DEVICE_TABLET`, alles andere → `DEVICE_POS`), und der Gerätetyp kommt beim
Pairing aus dem Client-Request. **`DEVICE_KIOSK` entsteht so nicht** — der
Resolver kennt keinen `kiosk`-Zweig, und `DeviceType` kennt den Wert gar nicht
(`pos-counter`/`kds`/`tablet`/`other`). Solche Schlüssel gibt es nur über das
Rollen-Dropdown in `apps/admin-client/.../apikey-form.ts`; der Matrix-Eintrag
ist dort Vorsorge, und ein Kiosk-Client existiert im Repo noch nicht.

Beide hatten keinen `PRINT_SERVER`-Eintrag in der Matrix — ohne die Erweiterung
hätte ausgerechnet die Korrektur einem Tablet den Bondruck genommen. Beide haben ihn jetzt als `CREATE` (mobiler Kellner:
Rechnung am Tisch; Kiosk: Abholbon), und `CREATE` bleibt es: `/start`, `/stop`
und `/restart` verlangen `MANAGE` und gehören weiter dem Admin-Panel über den
JWT-Zweig.

### Zwei Dinge, die dabei bewusst so entschieden sind

**Kein Fallback mehr.** Ein Record ohne `role` erbte vorher lautlos Druckrechte.
Jetzt bleibt die Rolle `undefined`, `hasEffectivePermission` liefert `false`, und
der Aufruf endet mit 403 — sichtbar statt lautlos. Das ist Defense-in-Depth und
kein erwarteter Bestandsfall: Die SQLite-Spalte `apikeys.role` ist `NOT NULL`,
in einer migrierten Edge-DB kann der Fall nicht auftreten. Der Test dafür misst
deshalb die **Abwesenheit des Fallbacks**, nicht den Umgang mit realen Daten. Das Wide-Event trägt die
Rolle als `user.role ?? null`, weil ein fehlendes Feld im JSON sonst gerade den
Fall verschwinden ließe, den man darin sehen will.

**Der Print-Pfad war die Inkonsistenz, nicht der Schutz.** `apikeyDataSchema`
erlaubte `role` aus allen `UserSystemRole`-Werten, `PLATFORM_OWNER` eingeschlossen,
und `printServerAuthorize` hat für diese Rolle einen Bypass. Das war keine neue
Lücke: `channels.ts` liest die Rolle seit jeher korrekt, ein solcher Schlüssel
hatte über die Feathers-Services längst weitreichende Rechte. Die Allowlist gehört
an die Ausstellung (`apikeyDataSchema`), nicht als stiller Deckel in den
Print-Pfad — ein Deckel dort hätte den offenen Weg über die Services verdeckt,
statt ihn zu schließen.

**Erledigt mit panary/panary-core#334:** Die Anlage akzeptiert nur noch die vier
`DEVICE_*`-Rollen — Details in
[Rollen-Allowlist bei der Ausstellung](geraete-credential-lifecycle.md#rollen-allowlist-bei-der-ausstellung).
Der zweite Resolver im Nachbar-Repo ist als panary/panary-cloud#470 offen; dort
wirkt die Einschränkung erst nach einem Pin-Bump von `@panary/apikeys`.

**Merksatz, Fortsetzung des Nachtrags von 2026-08-04:** Dort war die Lehre, nach
Konsumenten außerhalb der Hook-Chain zu suchen. Hier kommt die zweite dazu —
**ein Feldname, der eine Ebene weiter richtig ist, ist hier noch lange nicht
richtig.** Der Zugriff war typseitig durch einen Cast abgesichert
(`as { deviceRole?: UserSystemRole }`) und damit für den Compiler unsichtbar;
gefunden hat ihn erst der Vergleich mit dem Schema. Der Test-Fixture zementierte
ihn zusätzlich, weil er denselben falschen Feldnamen setzte wie die Middleware.

## Tests

- `apps/api-edge/src/print-server/authorize.middleware.spec.ts`: Matrix-Fälle
  (DEVICE_POS, TENANT_MANAGER, TENANT_STAFF), additiver Grant
  `grant:print-server:create`, 401 ohne Benutzer und der Nachweis, dass jede
  Abweisung ein Wide-Event schreibt.
- `libs/shared/backend/src/hooks/authorize.hook.spec.ts` (65 Tests gesamt in
  shared-backend): Bypässe, Matrix-/Grant-Fälle, JSON-String-Permissions,
  MANAGE-only-Fallback, Wildcard-Wegfall, CAN_CLOCK_IN-Sonderfall (inkl.
  Scoping auf users-Ressource), komplette Custom-Method-Tabelle (Rolle × Methode).
- `libs/domains/users/domain/src/lib/effective-permissions.spec.ts`:
  `hasEffectiveAbility` (Matrix-Ability, permissions-Ability, Negativfälle).
- `apps/api-edge`-Integrationstests (197 Tests) decken die echten Flows
  (verifyPin, sync-outbox, Bootstrap) unverändert grün ab.

- `apps/api-edge/src/print-server/authorize.middleware.spec.ts` (Nachtrag
  2026-09-18): alle vier `DEVICE_*`-Rollen dürfen `CREATE`, keine davon `MANAGE`,
  und ein Benutzer ohne Rolle wird mit 403 abgewiesen und im Wide-Event als
  `role: null` benannt. Die Datei läuft bewusst **ohne** `vi.mock` der
  users-Domain — mit gemocktem `hasEffectivePermission` wäre nur gemessen, dass
  die Middleware etwas fragt, nicht was dabei herauskommt.
- `apps/api-edge/src/print-server/auth.middleware.spec.ts`: die Rolle stammt aus
  `role`, ein zusätzlich am Record hängendes `deviceRole` bleibt folgenlos, und
  ein Record ohne `role` erbt keinen POS-Fallback.
- `libs/domains/users/domain/src/lib/effective-permissions.spec.ts` (Nachtrag
  2026-09-18): `PRINT_SERVER: CREATE` für alle vier Geräterollen, `false` für
  `TENANT_STAFF` und für `undefined`.
