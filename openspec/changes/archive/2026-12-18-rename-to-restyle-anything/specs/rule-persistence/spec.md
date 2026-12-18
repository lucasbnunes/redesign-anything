# Spec Delta

## MODIFIED Requirements

### Requirement: The data directory is configurable
The server SHALL use `~/.restyle-anything/` by default, accept `RESTYLE_DATA_DIR` as an override, and give a supplied `--data-dir` command-line value precedence over the environment. The server SHALL NOT read, import, or migrate data from the legacy `~/.redesign-anything/` directory.

#### Scenario: Default storage location
- **WHEN** the server starts without a CLI or environment data-directory override
- **THEN** it creates and uses the `.restyle-anything` directory below the user's home directory

#### Scenario: Both overrides are present
- **WHEN** both `--data-dir` and `RESTYLE_DATA_DIR` are supplied with different paths
- **THEN** all rule, stylesheet, and history files use the CLI-selected directory

#### Scenario: Legacy data directory is ignored
- **WHEN** the server starts with a legacy `~/.redesign-anything/` directory present but no override configured
- **THEN** the server uses `~/.restyle-anything/` without reading or migrating the legacy directory
