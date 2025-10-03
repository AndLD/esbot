#!/bin/bash

# Directory containing logs
LOG_DIR="logs"

# Find the newest log file by converting DD.MM.YYYY_HH-MM-SS -> YYYYMMDDHHMMSS for sorting
NEWEST_FILE=$(ls "$LOG_DIR" | awk -F'[_.-]' '{
    # $1=DD, $2=MM, $3=YYYY, $4=HH, $5=MM, $6=SS
    printf "%s %s\n", $3 $2 $1 $4 $5 $6, $0
}' | sort | tail -n 1 | awk '{print $2}')

# Tail the newest log file with ccze for colored output
tail -f "$LOG_DIR/$NEWEST_FILE" | ccze -A