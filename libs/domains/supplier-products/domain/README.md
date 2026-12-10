# supplier-products-domain

Konkrete Hersteller-/Lieferanten-Produkte (mit GTIN, Verpackung, Preis,
Allergenen, Nährwerten). N:1 unter einer generischen Zutat (`Ingredient`).

`sku` ist die optionale Artikelnummer beim Lieferanten (frei, nicht eindeutig, 1–64 Zeichen); anders als `gtin`
hat sie im Schema kein festes Muster und keine Eindeutigkeits-Vorgabe.

`traces` ist die optionale Liste „Kann Spuren enthalten“ (Allergen-Codes, aus OFF `traces_tags`) und steht im
Lieferanten-Produkt wie im Vorschau-DTO. Sie ist bewusst ein eigenes Feld: `allergens` bedeutet „Enthält“, Spuren
fließen nie dorthin, sonst zeigte die Aggregation dem Gast „Enthält“, wo OFF nur „Spuren“ sagt.

Trägt Provenance (`source: MANUAL | OFF | GS1`) und den ungefilterten
OFF-Payload als `sourceMeta`. Wird konsumiert von `IncomingGoods` und vom
`api-cloud`-Service `supplier-products`.

Siehe `panary-cloud/docs/domains/ingredients-supplier-products-konzept.md`.

## Building

Run `nx build supplier-products-domain` to build the library.

## Running unit tests

Run `nx test supplier-products-domain` to execute the unit tests via [Vitest](https://vitest.dev/).
