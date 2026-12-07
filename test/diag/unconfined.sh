# Throwaway: does claude use HTTP_PROXY on macOS with no sandbox? Logs what the proxy and the mock see.
cd "$(mktemp -d)" && mkdir home
node "$GITHUB_WORKSPACE/test/diag/servers.mjs" > srv.log 2>&1 &
sleep 1
for base in http://127.0.0.1:47011 http://mock.vigiles.invalid:47011; do
  : > srv.log
  env -i PATH="$PATH" HOME="$PWD/home" ANTHROPIC_API_KEY=sk-ant-dummy CLAUDE_CODE_PROXY_RESOLVES_HOSTS=true ANTHROPIC_BASE_URL=$base \
    HTTP_PROXY=http://localhost:47012 HTTPS_PROXY=http://localhost:47012 http_proxy=http://localhost:47012 https_proxy=http://localhost:47012 \
    claude -p hi --max-turns 1 > out.txt 2>&1 &
  pid=$!; sleep 8; kill $pid 2>/dev/null
  echo "== unconfined $base"; sort srv.log | cut -c8- | uniq -c
done
