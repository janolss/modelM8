# Known issues with the 2c8 API

Behaviour of the 2c8 backend that modelM8 cannot work around. Each entry says what was seen, so it can be checked again after a 2c8 update.

## Version these notes are for

Read from the OpenAPI specification that the test server publishes itself (`GET /api/v1/openapi.json`), on 2026-12-12:

| | |
|---|---|
| 2c8 build (`x-2c8-build.version`) | **2026.1-u4** |
| Build commit (`x-2c8-build.commit`) | `131780f507d5b5fa3e4b4077b9aa3c739dffa529` |
| Specification | "MT backend REST API documentation", `info.version` 1.0.0 (it does not change between builds, so the build version above is the one to go by), OpenAPI 3.0.1 |
| Paths in the specification | 128 |

Everything below was seen against that build. After a 2c8 update, compare `x-2c8-build.version` and check each entry again.

The entries up to and including "A symbol's home model and the models it is in" were checked again on 2026-12-18 in new sandbox repositories, through the API and in the 2c8 Modeling Tool 2026.1.12. The specification still said 2026.1-u4; the Modeling Tool reported the server as `2026.1-u3`.

## Status from 2c8

From 2c8 support, December 2026.

| Entry | Status |
|---|---|
| Template's export data not imported | By design: import and export stay in the Modeling Tool. Planned change: `withDefaultData: true` creates some predefined description types and layer types. |
| `templateRepository` with `languages` gives 500 | Confirmed bug (MTB-517). |
| Default description type | By design: the client creates it when the repository is opened. Planned change: `uuid` can be set when a description type is created. |
| `refinement` of description types | Confirmed bug, including the dropdown that keeps only its last alternative (MTB-516, MTB-520). Data and input types will be validated. |
| Home model and "used in" | Not a bug: use `overrideResultContext`. |
| Lists cannot be created | Not supported. Writing plugin data works but depends on the client's internal format. |
| Matrices | Confirmed bug: the XML structure, the 500s without `hideEmpty` or `iconURLByLanguage`, and icons that ignore the language (MTB-515, MTB-518, MTB-519). Avoid `PATCH` of existing matrices until fixed. |

## A repository created from a configuration template does not get the template's export data

**Seen (build 2026.1-u4):** `POST /api/v1/repositories` accepts `configuration`, the UUID of a configuration template (`GET /api/v1/configuration-templates`). The new repository gets the template's configuration, identical field by field, including the `exportdata` field (`name: default_content`, `createLanguages: true`, and a zip file as base64 in `value`).

The content of that zip file is **not** read into the new repository. A repository created this way had 0 description types, 0 document types, 0 layer types and 0 matrices, although the zip holds 3 description types, 3 document types, 12 layer types, 2 matrices, 8 queries and a publish profile. It had only the languages given in the request.

**In the 2c8 UI** the export data is read in after the repository has been created from a template. The API does the creation only, and opening a repository created through the API in the UI does not read it in either: after opening, the repository had the UI's own description type (see below) and still 0 document types, layer types, lists, matrices and publish profiles.

**No endpoint for it:** the API has no endpoint that imports or exports repository data. The pieces that can be created one by one are description types, document types, layer types, matrices and plugin data. Publish profiles can only be read. The queries in the zip (`query/*.xml`) are the saved lists of the 2c8 UI, and lists cannot be created through the API either (see the entry below).

**What does work:** `POST /api/v1/repositories` with `templateRepository` (the UUID of a repository marked as template in 2c8) makes a copy of that repository, with its configuration, languages and the content that it holds. `languages` must then be left out of the request, which otherwise gives a 500 (checked again on 2026-12-18 with a repository created through the API with `template: true`; without `languages` the copy is answered with 202).

**Consequence for modelM8:** `create_repository` sends `configuration` when given (UUID or template title) and then adds the default content itself, from the configuration's `exportdata` or, if the server has none, from the bundled `knowledge/default-content/standard-4.5.zip`. Lists and matrices are written as plugin data in the form the UI stores them, with titles only for the repository's languages. Description types that need `refinement` (Status, Kategori) and publish profiles are not created. It never sends `templateRepository`.

## The default description type is created when a repository is opened in the UI

**Seen (build 2026.1-u4):** a repository created with `POST /api/v1/repositories` has no description types, also not after a minute or more. When the repository is opened in the 2c8 UI, the UI creates one: UUID `f21aef69-9772-49bd-b6c1-4f3e55fc3887`, rich text, connected to all 43 object types, and nothing else from the default content. Its title is in the language of the UI ("Description" for an English UI), for each language of the repository that has none. A repository that nobody has opened has none, so a check after creation finds an empty list.

**UUID cannot be set:** `uuid` in `POST …/description-types` is accepted but ignored, and the server gives the new type its own UUID. A `PATCH` with `uuid` answers 200 and changes nothing. A description type that a client creates is therefore never the one that the UI creates.

**Consequence:** a client that creates the description type Beskrivning/Description itself, as `create_repository` does, gets a second one when someone opens the repository in the UI, with the same name and another UUID. To avoid it, create it only if the repository has no description type with that name, and expect the UI to add its own on the first opening. Anything that refers to the type by UUID, such as the saved queries in the default content, must use the UUID that the server gave and not the one from the export data.

## Description types created through the API: `refinement` cannot be set

**Seen (build 2026.1-u4, checked again on 2026-12-18):** description types of each kind were created with `POST /api/v1/repositories/{repositoryId}/description-types`. They are listed in the UI under Beskrivningar och fält and show in the properties dialog of a symbol they are connected to: fields under Fält, rich text as tabs under Beskrivning. (On 2026-12-12 they were not seen in the UI; this did not happen again.) The problem is `refinement`, the per-language settings of a field, which the API does not let a client set.

Data types and input types, with `refinement` as the UI stores it:

| Field | `dataType` | `inputType` | `refinement` in the UI |
|---|---|---|---|
| Text (single line) | `se.conciliate.simple.text` | `simple-text-editor` | none |
| Number | `se.conciliate.number` | `se.conciliate.number.editor` | `<se.conciliate.number.refinement>` with `max-column`, `min-column`, `separator-column`, `unit-column` |
| Objects | `se.conciliate.symbol.attribute` | `se.conciliate.symbol.editor` | `<se.conciliate.option.refinement><symbol-type><symbol-type-column>ROLE</symbol-type-column>…` |
| Dropdown options | `se.conciliate.option.attribute` | `se.conciliate.option.editor` | `<se.conciliate.option.refinement>` with one `option` (`key-column`, `value-column`) per alternative |
| Relation field | `se.conciliate.relation.attribute` | `se.conciliate.relation.editor` | `<se.conciliate.option.refinement><relation><relation-type-column>` = UUID of the custom relation |
| Rich text | `se.conciliate.rich.text` | `rich-text-editor` | none |

**What the API does with `refinement` in `titles`:**

- For Number, Objects and the relation field a non-empty `refinement` is answered with 400 "Invalid request format", on `POST` and on `PATCH`. This holds also for the exact `refinement` of a field made in the UI: a `PATCH` of that field with its own unchanged `refinement` is refused, so a field cannot be read and written back as it is. An empty string is refused too, for every kind, so `refinement` must be left out.
- For Dropdown options the XML of a UI-made field is accepted, but the server turns it into JSON and keeps only the last alternative (`{"option":{"keyColumn":"…","valueColumn":"Delvis"}}`). A JSON array is refused.
- The server does not check `dataType` and `inputType`: invented values (`se.conciliate.string`, `se.conciliate.text`) are answered with 201.
- Without `refinement` the API stores an empty string.

**What the UI makes of it:**

| Created through the API | In the 2c8 UI |
|---|---|
| Number without `refinement` | Shows the UI's defaults (max 1000, min 0, decimal sign `,`, unit "kr"). |
| Objects without `refinement` | Object type Aktivitet. |
| Dropdown without `refinement` | One alternative, "Val 0". |
| Dropdown with alternatives (stored as JSON) | One alternative, "Val 0". The log has `SEVERE: Failed to find elements: '{"option":…}'` (`XMLRefinement`, "Innehållet är inte tillåtet i prologen"), in the properties dialog and in the list filter. |
| Relation field (no relation, as the API refuses one) | The settings show the first custom relation, but the properties dialog shows only the label and an error dialog each time it opens: `NullPointerException: Cannot invoke "SqlScriptResult.getResultType()" because "result" is null` (`MTListImpl.execute` from `ListView`). |
| Invented `dataType` | Listed with field type "Okänd datatyp"; not shown in the properties dialog. |

Opening a repository with description types made through the API also logs `SAXParseException … Filen har avslutats för tidigt` from `ListScriptUpdater.parseRefinements`: the UI reads the empty `refinement` as XML. A repository with only UI-made types does not log it.

A repository created through the API has no publish profile, and the rich text editor then logs `Could not find layout.json in publish profile` for each rich text tab.

**What works:** `POST …/relations` creates a custom relation that **shows in the UI** (the flag `uiGenerated` must be sent, otherwise 400 "UI generated flag must be provided"), and `POST …/relations/check` compiles a script. Lists are created as plugin-data (see below) and **do** show in the UI.

**Consequence for modelM8:** never send `refinement`. Only kinds that need none (text, rich text) come out usable. `create_repository` leaves out the default content's Status (dropdown) and Kategori (checklist), which would get no alternatives, and lists them in `skipped` to be added in the UI. A relation field or a dropdown must be finished in the UI.

## A symbol's home model and the models it is in

The API has no field on a symbol for its home model or the models it is in, but `POST …/lists/execute` (and `…/lists/{listId}/execute`) gives both when asked. The field that does it, `overrideResultContext`, is in the specification (`MtbExecuteListDto`, also `MtbExecuteQueryDto`) without a description.

Checked on 2026-12-18 (build 2026.1-u4):

- `overrideResultContext: ["MODEL"]` adds `contexts` to each row: one entry per model the symbol is placed in, with `type: MODEL`, the model's `uuid`, `title` and `icon` (such as `icon:model/PROCESS_MODEL`). The column `usages` ("Used in" in the UI) is then filled too. Without the field both are empty, which is what was reported earlier. `["SYMBOL"]` gives no models.
- In Lättkrängt IMS one query over all symbols (no `symbol-types`) gave 265 rows in about 200 ms. For every symbol the models in `contexts` were exactly the models whose canvas holds it (all 28 canvases read for comparison). Symbols in no model are included with empty `contexts`.
- The column `home-model` gives only the title of the home model. The home model is the model where the symbol's vertex has `owningDataObject: true` (in `GET …/canvas` and `…/canvas/vertices`). For all 68 rows of "Processer och aktiviteter" this agreed with `home-model`; no symbol had more than one, and 19 had none.
- `approvedVersions: true` limits the result to approved versions, so a repository without approved versions gives no rows. `false` and leaving it out give the same result.
- With an unsaved `queryXML`, leaving out `columns` answers 500. Send at least one column; an empty array works.
- `columns` replaces the list's own columns, and `filterOnModel` (a model UUID) limits the result to the symbols of that model.

**Consequence for modelM8:** `find_symbol_usage` asks one list query over all symbols with `overrideResultContext: ["MODEL"]` and reads only the canvases of the models it names, where it reads RACI and marks the home model from `owningDataObject`. If the server refuses the query, or gives no models for any symbol, it reads every model as before; `foundBy` says which way was used.

## Lists cannot be created

**Seen (build 2026.1-u4):** `POST /api/v1/repositories/{repositoryId}/lists` answers 405. Lists can be read (`GET …/lists`) and executed, but not created.

**Observation:** a list can be created by writing it straight as plugin-data (`POST …/plugin-data`) in the format that 2c8 uses inside: provider `93e42c60-8419-11e3-baa7-0800200c9a66`, key `query`, and an `<entity>` as `textContent` (`columnIdFilter` with the columns separated by `:`, `queryXML`, `uuid`, titles per language). The list then shows in the UI and in `GET …/lists`. The format is not documented.

The 8 queries of the default content (Processer och aktiviteter, Befattningar och roller, Risker, Modeller, Alla dokument, Mallar, Policys, Checklistor) are lists in this format.

**Consequence for modelM8:** `create_repository` creates the lists of the default content as plugin-data, with a title for each language of the repository and none for a language it does not have.

## Matrices created through the API show without relations and titles in the UI

**Seen (build 2026.1-u4, 2026-12-18):** a matrix created with `POST /api/v1/repositories/{repositoryId}/matrices` is answered with 201. `GET` returns exactly what was sent, and `POST …/matrices/{matrixId}/execute` gives the right markings. In the 2c8 UI the same matrix has no relations and wrong titles.

The test was a copy of a responsibility matrix made in the UI: `xlist` the list "Processer och aktiviteter", `ylist` the list "Befattningar och roller", `xqueryGrouping: MODEL`, four relations of `type: RELATIONS` with `edgeType` `RACI_ACCOUNTABLE`, `RACI_RESPONSIBLE`, `RACI_CONSULTANT` and `RACI_INFORMED`, and titles and icons in Swedish and English.

**Cause:** a matrix is stored as plugin-data with provider `19cb5362-246b-4e71-bf5f-1668ee14dfd4` and key `matrix`. The API writes another XML structure there than the UI does:

| | Made in the UI | Made with `POST …/matrices` |
|---|---|---|
| Root | `<entity>` with `<annotated>` (the `field-value` elements) and `<custom>` | `<matrix>`, with the `field-value` elements straight under it |
| Titles | `<custom><titles><title language="…" value="…"/></titles>` | `<title …/>` straight under the root |
| Relations | `<custom><relations><relation …/></relations>` | `<relation …/>` straight under the root |
| `yColors` | `<yColors/>` | missing |

The API reads both forms, the UI only the first.

**What works:** writing the matrix as plugin-data (`POST …/plugin-data`, `plugin` `19cb5362-246b-4e71-bf5f-1668ee14dfd4`, key `matrix`, `root: true`) with the `<entity>` structure of the UI as `textContent`. Such a matrix shows correctly in the UI, with relations and titles in each language, and also through `GET …/matrices` and `execute`. Icons per language are attributes `icon-<locale>` (`icon-sv_SE`, `icon-en_GB`) beside a default `icon`. The format is not documented.

**Also seen:** `execute` with `language` set to English returns the Swedish icons (H/U/K/I and not A/R/C/I), so the icons do not follow `language`.

**Also seen:** `POST …/matrices` answers 500 when `hideEmpty` is left out, or when a relation has no `iconURLByLanguage` (an empty object is enough). `PATCH …/matrices/{matrixId}` rewrites the stored XML in the API's form, also for a matrix made in the UI, which then no longer shows correctly in the UI. `PATCH …/plugin-data/{pluginDataId}` can change only `content` and `textContent`; `root` stays as it was created. The API stores a matrix it creates under a plugin-data entry with the matrix's own UUID; the UI uses another UUID for the entry.

**Consequence for modelM8:** `create_matrix` sends `POST …/matrices` (which checks the matrix and turns language UUIDs into the locales of the icons), reads the entry it stored, deletes it and writes the matrix again as plugin-data in the UI's form, with `root: true` and the same matrix UUID. `update_matrix` sends `PATCH …/matrices/{matrixId}` and then always rewrites the entry in the UI's form; with no fields it only rewrites a matrix made through the API earlier. `create_repository` writes the matrices of the default content as plugin-data in the UI's form. Checked in the 2c8 UI on 2026-12-18: matrices made by `create_matrix`, changed by `update_matrix`, repaired by `update_matrix` without fields, and the default content's matrices all show with their relations and titles.

See also [dev/API-GAP-ANALYSIS.md](dev/API-GAP-ANALYSIS.md) for what is known so far.
