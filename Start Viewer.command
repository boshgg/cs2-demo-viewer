#!/bin/sh
set -eu
CDPATH= cd "$(dirname "$0")"
exec ./bin/cs2-viewer -open "$@"
