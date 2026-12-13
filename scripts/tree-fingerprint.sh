#!/bin/bash
# Fingerprints of the working tree, so a test result can name exactly what was tested. Run from the repository root:  bash scripts/tree-fingerprint.sh
#   full  : sha256 over the per-file sha256 of every tracked and untracked, non-ignored file (sorted with LC_ALL=C), excluding docs/verification/logs/
#   code  : the same, additionally excluding docs/ and every *.md (documentation and the verification ledger), so recording a result does not change
#           the fingerprint of the code that produced it
# Each prints 16 hex characters. Files listed but missing on disk (deleted, unstaged) are skipped.
fp() { git ls-files -co --exclude-standard | grep -v '^docs/verification/logs/' | { if [ "$1" = code ]; then grep -v -E '^docs/|\.md$'; else cat; fi; } | LC_ALL=C sort | while read -r f; do [ -f "$f" ] && sha256sum "$f" | cut -d' ' -f1; done | sha256sum | cut -c1-16; }
echo "full=$(fp full) code=$(fp code) files_full=$(git ls-files -co --exclude-standard | grep -v '^docs/verification/logs/' | wc -l)"
