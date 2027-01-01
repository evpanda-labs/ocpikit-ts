# Security

This page says how to report a vulnerability in `@evpanda/ocpikit`, what counts as one, and which versions receive fixes.

## Reporting a vulnerability

Please report a vulnerability privately, not in a public issue: use **Report a vulnerability** on this repository's Security tab (GitHub's private vulnerability reporting). The maintainers acknowledge the report, agree on a fix and a disclosure date with you, and credit you if you wish.

## What counts

This package reads OCPI messages from other parties, so it handles untrusted input. For example:

- input that makes reading or checking take a very long time, or use a lot of memory;
- a check that accepts input it should refuse, or a value that changes when it is read and written again (numbers in particular);
- anything that lets one party's message affect another party's data.

## Supported versions

Only the latest release receives fixes.
