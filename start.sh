#!/bin/sh
# Starts my-editor on Mac or Linux: ./start.sh
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python is not installed, and my-editor needs it. Get it from https://www.python.org/downloads/"
  exit 1
fi
exec python3 start.py "$@"
