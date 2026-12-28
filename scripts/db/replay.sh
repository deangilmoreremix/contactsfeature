#!/usr/bin/env bash
# usage: replay.sh <dbname> <label>   (throwaway local PG on /tmp/cfpg:55432)
DB=$1; LABEL=$2; OUT=${3:-/tmp/claude-0/s/656860332984/scratchpad}
MIG=/home/user/contactsfeature/supabase/migrations
: > $OUT/replay_$LABEL.tsv
for f in $(ls $MIG/*.sql | sort); do
  b=$(basename $f)
  if psql -h /tmp/cfpg -p 55432 -U postgres -d $DB -X -q -v ON_ERROR_STOP=1 -1 -f $f >$OUT/log_${LABEL}_$b.txt 2>&1; then
    echo -e "$b\tok" >> $OUT/replay_$LABEL.tsv
  else
    echo -e "$b\tFAILED\t$(grep -m1 -E 'ERROR' $OUT/log_${LABEL}_$b.txt | tr '\t' ' ')" >> $OUT/replay_$LABEL.tsv
  fi
done
cat $OUT/replay_$LABEL.tsv
