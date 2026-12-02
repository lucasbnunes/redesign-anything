# Spec Delta

## MODIFIED Requirements

### Requirement: Injection starts before page scripts
The extension SHALL run its lightweight CSS injector on HTTP and HTTPS pages at `document_start`, without loading React or other UI code in the content-script startup path. The built manifest SHALL reference the injector as a standalone script that the browser executes directly, without an asynchronous loader that defers it past `document_start`.

#### Scenario: Matching page navigation
- **WHEN** Chrome loads an HTTP or HTTPS page covered by the manifest
- **THEN** the injector starts at `document_start` before ordinary page scripts execute and without mounting a user interface

#### Scenario: Built manifest injects the startup script directly
- **WHEN** the production build's manifest and content-script bundle are inspected
- **THEN** the `document_start` entry references the standalone injector script instead of a loader that dynamically imports it, and the startup bundle contains no UI-framework code

#### Scenario: Warm cache beats the first page script
- **WHEN** a page whose origin holds a valid matching cache entry loads and the page's first ordinary page script executes
- **THEN** the extension's style elements for the cached rules are already attached to the document
