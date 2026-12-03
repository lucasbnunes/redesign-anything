# Spec Delta

## ADDED Requirements

### Requirement: Rule CSS editing shows highlighting, line numbers, and the panel theme
The Side Panel rule editor SHALL edit CSS in a code editing surface that shows CSS syntax highlighting, numbers each line, and renders in a light theme consistent with the surrounding panel interface.

#### Scenario: CSS is highlighted and lines are numbered
- **WHEN** the editing surface shows rule CSS
- **THEN** selectors, properties, values, and comments receive distinct highlight colors and every line shows its line number

#### Scenario: The editor matches the panel theme
- **WHEN** the editing surface is open in the Side Panel
- **THEN** its colors follow the light GitHub-style theme so it blends with the light panel interface instead of contrasting with it

### Requirement: The CSS editor assists structural editing
The Side Panel CSS editor SHALL assist structural editing with auto-indentation, bracket pair matching and closing, an active-line highlight, soft line wrapping, and in-editor undo and redo.

#### Scenario: Newline inside a block auto-indents
- **WHEN** the user starts a new line while editing CSS
- **THEN** the new line keeps the current indentation level without manual spacing

#### Scenario: Brackets and quotes pair automatically
- **WHEN** the user types an opening bracket or quote character
- **THEN** the matching closing character is inserted and the pair is highlighted while the cursor is inside it

#### Scenario: Undo and redo inside the editor
- **WHEN** the user invokes undo or redo while editing CSS
- **THEN** the draft text steps back or forward through the user's editing history without leaving the editing surface

### Requirement: The CSS editor provides in-editor search
The Side Panel CSS editor SHALL provide a find control that searches the draft CSS, highlights matches, and moves between them without leaving the editing surface.

#### Scenario: Search the draft CSS
- **WHEN** the user opens the find control in the CSS editor and enters a search term
- **THEN** occurrences of the term in the draft are highlighted and the user can step forward and backward between them

### Requirement: The CSS editor keeps draft and accessibility semantics
The CSS editing surface SHALL expose the CSS label as its accessible name, keep standard keyboard text-editing semantics on one focusable surface, and route every change through the existing draft flow so preview, save, and discard behavior is unchanged.

#### Scenario: The editing surface keeps an accessible name
- **WHEN** assistive technology or a label-based query reaches the CSS field
- **THEN** the editing surface answers to the CSS label as its accessible name

#### Scenario: Editing aids do not change commit semantics
- **WHEN** the user edits CSS through the editing aids
- **THEN** typing still publishes the ephemeral preview without committing, Save still commits one new version and revision, and Discard still restores the committed CSS
