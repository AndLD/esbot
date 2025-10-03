#!/bin/bash

# Directory containing logs
LOG_DIR="logs"

# Find the newest log file based on the date in filename
NEWEST_FILE=$(ls "$LOG_DIR" | sort | tail -n 1)

# Tail the newest log file with ccze for colored output
tail -f "$LOG_DIR/$NEWEST_FILE" | ccze -A