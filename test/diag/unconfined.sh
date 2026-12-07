# Throwaway: does claude use HTTP_PROXY on macOS with no sandbox, with and without the extra proxy env srt injects?
cd "$(mktemp -d)" && mkdir home
node "$GITHUB_WORKSPACE/test/diag/servers.mjs" > srv.log 2>&1 &
sleep 1
P=http://localhost:47012
for extra in "" "ALL_PROXY=$P all_proxy=$P" "NODE_USE_ENV_PROXY=1" "ALL_PROXY=$P all_proxy=$P NODE_USE_ENV_PROXY=1 GRPC_PROXY=$P grpc_proxy=$P FTP_PROXY=socks5h://localhost:47013 ftp_proxy=socks5h://localhost:47013 RSYNC_PROXY=localhost:47013"; do
  : > srv.log
  env -i PATH="$PATH" HOME="$PWD/home" ANTHROPIC_API_KEY=sk-ant-dummy CLAUDE_CODE_PROXY_RESOLVES_HOSTS=true ANTHROPIC_BASE_URL=http://127.0.0.1:47011 \
    HTTP_PROXY=$P HTTPS_PROXY=$P http_proxy=$P https_proxy=$P $extra \
    claude -p hi --max-turns 1 > out.txt 2>&1 &
  pid=$!; sleep 8; kill $pid 2>/dev/null
  echo "== unconfined extra=[$extra]"; sort srv.log | cut -c8- | uniq -c
done
