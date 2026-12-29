"""Source-to-target mapping: match columns, then write the load-ready file."""

from __future__ import annotations

from spreadsheet_cleaner.mapping.prepare import (
    PrepareResult,
    prepare_table,
    write_prepared,
)
from spreadsheet_cleaner.mapping.suggest import (
    Match,
    mapping_yaml,
    schema_from_template,
    suggest_mapping,
    template_fields,
)

__all__ = [
    "Match",
    "mapping_yaml",
    "suggest_mapping",
    "template_fields",
    "schema_from_template",
    "PrepareResult",
    "prepare_table",
    "write_prepared",
]
