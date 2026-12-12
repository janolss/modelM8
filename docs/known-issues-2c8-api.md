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

## A repository created from a configuration template does not get the template's export data

**Seen (build 2026.1-u4):** `POST /api/v1/repositories` accepts `configuration`, the UUID of a configuration template (`GET /api/v1/configuration-templates`). The new repository gets the template's configuration, identical field by field, including the `exportdata` field (`name: default_content`, `createLanguages: true`, and a zip file as base64 in `value`).

The content of that zip file is **not** read into the new repository. A repository created this way had 0 description types, 0 document types, 0 layer types and 0 matrices, although the zip holds 3 description types, 3 document types, 12 layer types, 2 matrices, 8 queries and a publish profile. It had only the languages given in the request.

**In the 2c8 UI** the export data is read in after the repository has been created from a template. The API does the creation only.

**No endpoint for it:** the API has no endpoint that imports or exports repository data. The pieces that can be created one by one are description types, document types, layer types, matrices and plugin data. Queries can only be run (`POST …/queries/execute`), not created, and publish profiles can only be read.

**What does work:** `POST /api/v1/repositories` with `templateRepository` (the UUID of a repository marked as template in 2c8) makes a copy of that repository, with its configuration, languages and the content that it holds. `languages` must then be left out of the request, which otherwise gives a 500.

**Consequence for modelM8:** `create_repository` sends `configuration` when given (UUID or template title) and then adds the default content itself, from the configuration's `exportdata` or, if the server has none, from the bundled `knowledge/default-content/standard-4.5.zip`. Matrices and publish profiles are not created. It never sends `templateRepository`.

## The default description type is created when a repository is opened in the UI

**Seen (build 2026.1-u4):** a repository created with `POST /api/v1/repositories` has no description types, also not after a minute or more. When the repository is opened in the 2c8 UI, the UI creates one: UUID `f21aef69-9772-49bd-b6c1-4f3e55fc3887`, rich text, with the connections from the default content. Its title is in the language of the UI ("Description" for an English UI), for each language of the repository that has none. A repository that nobody has opened has none, so a check after creation finds an empty list.

**UUID cannot be set:** `uuid` in `POST …/description-types` is accepted but ignored, and the server gives the new type its own UUID. A `PATCH` with `uuid` answers 200 and changes nothing. A description type that a client creates is therefore never the one that the UI creates.

**Consequence:** a client that creates the description type Beskrivning/Description itself, as `create_repository` does, gets a second one when someone opens the repository in the UI, with the same name and another UUID. To avoid it, create it only if the repository has no description type with that name, and expect the UI to add its own on the first opening. Anything that refers to the type by UUID, such as the saved queries in the default content, must use the UUID that the server gave and not the one from the export data.

## Creating matrices does not work

TBD

See also [dev/API-GAP-ANALYSIS.md](dev/API-GAP-ANALYSIS.md) for what is known so far.
