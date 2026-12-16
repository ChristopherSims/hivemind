#!/bin/sh
# Hivemind Cline hook script.
# Copy to the Cline hooks directory as the exact event file name
# (PreToolUse, PostToolUse, TaskStart, TaskResume), then chmod +x.
# Requires HIVEMIND_CONFIG (absolute private config path) in the environment.
exec "{{HIVEMIND_PYTHON}}" -m hivemind.hooks --harness cline "$@"
