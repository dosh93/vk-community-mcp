#!/bin/zsh -f
set -eu
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "${0:A:h}"
node ./vk-mcp.cjs wall-key
