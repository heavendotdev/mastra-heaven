# Changelog

## 0.2.1

Support Heaven SDK 0.7 and 0.8. Without an explicit client, the adapter now requires a nonblank `HEAVEN_API_KEY` before starting a workspace. It never falls back to a saved CLI login.

## 0.2.0

Run Mastra workspaces in project sandboxes with the 0.7 SDK. The constructor now accepts a size and run limit. Jobs return combined output. Stop before taking a disk snapshot.

## 0.1.1

Published from GitHub Actions with npm provenance. No code changes.

## 0.1.0

Initial Heaven (heaven.dev) workspace provider.
