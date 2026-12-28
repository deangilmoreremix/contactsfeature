#!/usr/bin/env bash
# usage: fresh_db.sh <name>  -- recreate DB from the stub template (throwaway PG on /tmp/cfpg:55432)
P="psql -h /tmp/cfpg -p 55432 -U postgres -X -q -d postgres"
$P -c "drop database if exists $1" -c "create database $1 template postgres" -c "alter database $1 set search_path = public, extensions"
