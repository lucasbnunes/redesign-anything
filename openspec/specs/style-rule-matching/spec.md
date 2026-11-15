# style-rule-matching Specification

## Purpose

Provides a shared, validated rule contract and predictable URL selection and cascade behavior for every component that stores or applies redesign CSS.

## Requirements

### Requirement: Style rule records are validated
The system SHALL validate rule records with `id`, `name`, `urlPattern`, `patternType`, `css`, `enabled`, `version`, `updatedAt`, and `revisions`; it SHALL support optional `priority`, `deletedAt`, and revision `summary` fields.

#### Scenario: Valid complete rule
- **WHEN** a record contains all required fields, a supported pattern type, a positive integer version, valid timestamps, and valid optional fields
- **THEN** the system accepts it as a style rule with its typed values preserved

#### Scenario: Invalid rule data
- **WHEN** a required field is missing, a pattern type is unsupported, a version is not a positive integer, or a numeric field is not finite
- **THEN** the system rejects the record instead of passing invalid rule data to consumers

### Requirement: Revision metadata is bounded
The system SHALL validate revision entries with a positive integer `version`, creation timestamp, and optional summary, and SHALL reject rule records containing more than 20 revision entries.

#### Scenario: Revision limit exceeded
- **WHEN** a rule record contains 21 revision entries
- **THEN** the system rejects the record

### Requirement: Exact and prefix URL matching
The system SHALL support exact matching against the complete URL and prefix matching from the first character of the complete URL.

#### Scenario: Exact URL comparison
- **WHEN** an exact rule is evaluated against a URL
- **THEN** it matches only when the complete URL string equals `urlPattern`

#### Scenario: Prefix URL comparison
- **WHEN** a prefix rule is evaluated against a URL
- **THEN** it matches only when the complete URL string starts with `urlPattern`

### Requirement: Glob URL matching
The system SHALL support glob rules in which `*` matches any sequence of characters across the host, path, query, or fragment of the complete URL.

#### Scenario: Wildcard spans URL components
- **WHEN** a glob rule uses `https://example.com/*/settings*`
- **THEN** it matches `https://example.com/team/settings?tab=profile` and does not match `https://example.com/team/profile`

#### Scenario: Literal glob characters
- **WHEN** a glob pattern contains URL punctuation or regular-expression metacharacters other than `*`
- **THEN** those characters are treated literally and do not add pattern operators

### Requirement: URLPattern and regex URL matching
The system SHALL support standard `URLPattern` matching and JavaScript regular-expression matching against the complete URL.

#### Scenario: URLPattern match
- **WHEN** a `urlpattern` rule is evaluated against a URL
- **THEN** it matches according to standard `URLPattern` semantics for the supplied pattern

#### Scenario: Regular-expression match
- **WHEN** a `regex` rule is evaluated against a URL
- **THEN** it matches when its regular expression finds a match in the complete URL string

### Requirement: Invalid patterns fail closed
The system SHALL treat a syntactically invalid `urlpattern` or `regex` pattern as non-matching, and one invalid pattern SHALL NOT prevent evaluation of other rules.

#### Scenario: Invalid regular expression in a rule set
- **WHEN** a rule set contains an invalid regex followed by a valid rule matching the same URL
- **THEN** the invalid regex produces no match and the valid rule is still returned

### Requirement: Only active rules are eligible
The system SHALL exclude disabled rules and rules with a `deletedAt` tombstone from the rules eligible for URL matching and CSS application.

#### Scenario: Inactive matching rules
- **WHEN** a disabled or deleted rule otherwise matches the requested URL
- **THEN** the system omits it from the eligible rule set

### Requirement: Cascade order is deterministic
The system SHALL sort eligible matching rules in ascending order by `(priority ?? 0, patternTier, urlPattern.length, id)`, with regex and glob in tier 1, urlpattern and prefix in tier 2, and exact in tier 3.

#### Scenario: Manual priority overrides automatic tiers
- **WHEN** rules have explicit negative, zero, or positive priorities
- **THEN** lower numeric priorities sort before higher numeric priorities regardless of pattern tier

#### Scenario: Automatic tier and length ordering
- **WHEN** rules have equal effective priority
- **THEN** lower pattern tiers sort first and longer `urlPattern` strings sort later within the same tier

#### Scenario: Stable final tie-break
- **WHEN** rules have equal effective priority, pattern tier, and pattern length
- **THEN** lexicographically ascending rule IDs determine their order, producing the same order for every evaluation
