# Jarvis Twin

A chat app that shares one private brain with Jarvis on Base44.

## Run

1. Start the local proxy:
   ```bash
   export NVIDIA_API_KEY=...  # model key stays in this process
   export GITHUB_ACCESS_TOKEN=...  # repo-scope token stays in this process
   python3 proxy.py
   ```
2. Open https://ari-builds.github.io/jarvis-twin/
3. The app defaults to `http://127.0.0.1:8788/v1` and syncs through the proxy.

Direct model and GitHub keys can be entered in Settings for non-proxy use. They stay in the browser session and are never written to a repo.
