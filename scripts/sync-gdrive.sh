#!/usr/bin/env bash
# ==========================================================================
# LumiNote Pro — Automated Google Drive Cloud Backup Script
# Uses the official gdrive CLI to sync your SQLite database or JSON backup
# to a dedicated "LumiNote Pro Backups" folder on Google Drive.
# ==========================================================================
set -euo pipefail

BACKUP_FILE="${1:-./data/luminote.db}"
FOLDER_NAME="LumiNote Pro Backups"

if ! command -v gdrive >/dev/null 2>&1; then
  echo "Error: gdrive CLI not found on PATH." >&2
  exit 1
fi

if [ ! -f "$BACKUP_FILE" ]; then
  echo "Error: Backup source file not found: $BACKUP_FILE" >&2
  exit 1
fi

FOLDER_ID=$(gdrive readonly search --name-exact "$FOLDER_NAME" --type folder --json | jq -r '.[0].id // empty')
if [ -z "$FOLDER_ID" ]; then
  echo "Creating Google Drive folder: $FOLDER_NAME"
  FOLDER_ID=$(gdrive mutate mkdir "$FOLDER_NAME" --json | jq -r '.id')
fi

TARGET_NAME="luminote-backup-$(date +%Y%m%d-%H%M%S).$(basename "$BACKUP_FILE" | awk -F. '{print $NF}')"
TMP_COPY="/tmp/$TARGET_NAME"
cp "$BACKUP_FILE" "$TMP_COPY"
trap 'rm -f "$TMP_COPY"' EXIT

echo "Uploading $TARGET_NAME to Google Drive folder ($FOLDER_ID)..."
gdrive mutate upload "$TMP_COPY" --parent "$FOLDER_ID"
echo "✅ Google Drive backup complete!"
